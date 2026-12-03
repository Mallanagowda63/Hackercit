const prisma = require('../prismaClient');
const { getAdminEmail, getAdminPassword, effectiveRole } = require('../lib/adminConfig');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { sendEmail, isMailConfigured } = require('../lib/mailer');
const { getBadgePresentation, syncBadgesForUsers, syncUserBadge } = require('../lib/badgeService');
const { isSuperAdmin, filterByScope } = require('../lib/collegeScope');

const { getJwtSecret, text } = require('../lib/security');

const MIN_PASSWORD_LENGTH = 8;
const EMAIL_PATTERN = /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[A-Za-z]{2,}$/;

function normalizeRole(role) {
  const normalized = String(role || '').trim().toLowerCase();
  if (normalized === 'admin') return 'ADMIN';
  if (normalized === 'setter') return 'SETTER';
  if (normalized === 'student' || normalized === 'user') return 'USER';
  return null;
}

function toClientRole(role) {
  if (role === 'ADMIN') return 'admin';
  if (role === 'SETTER') return 'setter';
  return 'student';
}

// Indian mobile number: 10 digits starting 6-9, optionally written with +91 / 91 / 0, spaces or
// dashes. Returns the 10 digits, or "" when it is not a valid mobile number.
function normalizeMobileNumber(value) {
  let digits = String(value || "").replace(/[\s\-().]/g, "");
  if (digits.startsWith("+91")) digits = digits.slice(3);
  else if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : "";
}

function serializeUser(user) {
  const badge = getBadgePresentation(user);

  return {
    id: user.id,
    email: user.email,
    name: user.name || '',
    usn: user.usn || '',
    department: user.department || '',
    phone: user.phone || '',
    role: toClientRole(effectiveRole(user)),
    dbRole: effectiveRole(user),
    collegeId: user.collegeId ? String(user.collegeId) : null,
    superAdmin: isSuperAdmin(user),
    verified: Boolean(user.verified),
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    loginCount: user.loginCount || 0,
    badgeTier: badge.badgeTier,
    badgeLabel: badge.badgeLabel,
    badgeIds: badge.badgeIds,
    solvedProblemCount: badge.solvedProblemCount,
    badgeUpdatedAt: user.badgeUpdatedAt || null,
  };
}

async function sendVerificationEmail(user, token) {
  const verifyUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/verify?token=${token}`;

  try {
    if (!isMailConfigured()) {
      console.log('Verification URL (dev):', verifyUrl);
      return;
    }
    await sendEmail({ to: user.email, subject: 'Verify your email', text: `Click to verify: ${verifyUrl}` });
  } catch (err) {
    console.error('email send fail', err);
  }
}

function signToken(user) {
  return jwt.sign({ sub: user.id, role: effectiveRole(user) }, getJwtSecret(), { expiresIn: process.env.JWT_EXPIRY || '7d' });
}

function getDuplicateField(error) {
  const keyValue = error?.keyValue && typeof error.keyValue === 'object'
    ? Object.keys(error.keyValue)[0]
    : '';
  if (keyValue) return keyValue;

  const message = String(error?.message || '');
  if (message.includes('email')) return 'email';
  if (message.includes('usn')) return 'usn';
  return '';
}

function isDatabaseConnectionError(error) {
  const message = String(error?.message || '');
  const normalizedMessage = message.toLowerCase();
  const errorName = String(error?.name || '').toLowerCase();
  return (
    normalizedMessage.includes('database connection')
    || normalizedMessage.includes('querysrv')
    || normalizedMessage.includes('econnrefused')
    || normalizedMessage.includes('enotfound')
    || normalizedMessage.includes('mongodb')
    || normalizedMessage.includes('mongo')
    || normalizedMessage.includes('invalid scheme')
    || normalizedMessage.includes('invalid connection string')
    || normalizedMessage.includes('uri malformed')
    || normalizedMessage.includes('server selection')
    || normalizedMessage.includes('failed to connect')
    || errorName.includes('mongo')
  );
}

function getDatabaseConnectionErrorMessage(error) {
  const message = String(error?.message || '');
  const normalized = message.toLowerCase();

  if (normalized.includes('set database_url or mongodb_uri')) {
    return 'database connection failed: missing DATABASE_URL or MONGODB_URI on the deployed backend';
  }

  if (
    normalized.includes('authentication failed')
    || normalized.includes('auth failed')
    || normalized.includes('scram')
    || normalized.includes('bad auth')
  ) {
    return 'database connection failed: invalid MongoDB credentials';
  }

  if (
    normalized.includes('enotfound')
    || normalized.includes('econnrefused')
    || normalized.includes('unreachable network')
    || normalized.includes('timed out')
    || normalized.includes('server selection')
    || normalized.includes('failed to connect')
    || normalized.includes('getaddrinfo')
  ) {
    return 'database connection failed: backend could not reach MongoDB. Check Atlas network access and the connection string host list.';
  }

  if (
    normalized.includes('mongoparseerror')
    || normalized.includes('invalid scheme')
    || normalized.includes('invalid connection string')
    || normalized.includes('uri malformed')
  ) {
    return 'database connection failed: invalid MongoDB connection string';
  }

  return 'database connection failed';
}

function sendDatabaseConnectionError(res, error) {
  return res.status(503).json({ error: getDatabaseConnectionErrorMessage(error) });
}

exports.register = async (req, res) => {
  const { name, role, usn, department, phone } = req.body || {};
  const email = text(req.body?.email).trim().toLowerCase();
  const password = text(req.body?.password);
  if (!email || !password) return res.status(400).json({ error: 'email+password required' });
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (password.length < MIN_PASSWORD_LENGTH) return res.status(400).json({ error: `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.` });
  if (password.length > 200) return res.status(400).json({ error: 'Password is too long.' });
  try {
    const normalizedRole = normalizeRole(role);
    if (!normalizedRole) return res.status(400).json({ error: 'valid role required' });

    if (normalizedRole !== 'USER') {
      return res.status(403).json({ error: 'Sign up is for students only. The admin account is set up by the server.' });
    }

    const trimmedName = text(name).trim().slice(0, 120);
    const trimmedUsn = text(usn).trim().slice(0, 40);
    const trimmedDepartment = text(department).trim().slice(0, 120);

    if (!trimmedName) return res.status(400).json({ error: 'name required' });
    if (!trimmedDepartment) return res.status(400).json({ error: 'department required' });
    const mobileNumber = normalizeMobileNumber(phone);
    if (!mobileNumber) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number.' });

    // Sign-up is the same for everyone. A partner college adds its students afterwards.
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return res.status(409).json({ error: 'email in use' });
    if (trimmedUsn) {
      const usnExists = await prisma.user.findFirst({ where: { usn: trimmedUsn } });
      if (usnExists) return res.status(409).json({ error: 'usn in use' });
    }

    const hashed = await bcrypt.hash(password, 10);
    const lastLoginAt = new Date();
    const user = await prisma.user.create({
      data: {
        email,
        password: hashed,
        name: trimmedName,
        role: normalizedRole,
        // Keep optional fields undefined when blank so sparse unique indexes do not
        // treat multiple admin accounts as the same `null` USN value.
        usn: trimmedUsn || undefined,
        department: trimmedDepartment || undefined,
        phone: mobileNumber,
        lastLoginAt,
        loginCount: 1,
      },
    });

    // A college that uploaded its class list gets this student automatically.
    const joinedCollegeId = await require('./collegeController').joinFromRoster(user);
    if (joinedCollegeId) user.collegeId = joinedCollegeId;

    // create verification token
    const token = uuidv4();
    const inOneDay = new Date(Date.now() + 24 * 3600 * 1000);
    await prisma.verificationToken.create({ data: { token, userId: user.id, expiresAt: inOneDay } });
    await sendVerificationEmail(user, token);

    const authToken = signToken(user);
    return res.status(201).json({ token: authToken, user: serializeUser(user) });
  } catch (err) {
    console.error(err);
    if (err?.code === 11000) {
      const duplicateField = getDuplicateField(err);
      if (duplicateField === 'email') {
        return res.status(409).json({ error: 'email in use' });
      }
      if (duplicateField === 'usn') {
        return res.status(409).json({ error: 'usn in use' });
      }
      return res.status(409).json({ error: 'account data already exists' });
    }
    if (isDatabaseConnectionError(err)) {
      return sendDatabaseConnectionError(res, err);
    }
    return res.status(500).json({ error: 'server error' });
  }
};

exports.verifyEmail = async (req, res) => {
  const token = text(req.query?.token);
  if (!token) return res.status(400).json({ error: 'token required' });
  try {
    const record = await prisma.verificationToken.findUnique({ where: { token } });
    if (!record || record.expiresAt < new Date()) return res.status(400).json({ error: 'invalid or expired' });
    await prisma.user.update({ where: { id: record.userId }, data: { verified: true } });
    await prisma.verificationToken.delete({ where: { id: record.id } });
    return res.json({ ok: true });
  } catch (err) {
    console.error(err);
    if (isDatabaseConnectionError(err)) {
      return sendDatabaseConnectionError(res, err);
    }
    return res.status(500).json({ error: 'server error' });
  }
};

async function ensureDefaultAdmin() {
  const envAdminEmail = getAdminEmail();
  const envAdminPassword = getAdminPassword();

  if (!envAdminEmail || !envAdminPassword) return null;

  try {
    const existing = await prisma.user.findUnique({ where: { email: envAdminEmail } });
    const hashed = await bcrypt.hash(envAdminPassword, 10);

    if (existing) {
      if (existing.role !== 'ADMIN') {
        await prisma.user.update({
          where: { id: existing.id },
          data: { role: 'ADMIN', password: hashed },
        });
      }
      return existing;
    }

    const newAdmin = await prisma.user.create({
      data: {
        email: envAdminEmail,
        password: hashed,
        name: 'Admin User',
        role: 'ADMIN',
        verified: true,
      },
    });
    return newAdmin;
  } catch (err) {
    console.error('Error ensuring default admin account:', err?.message || err);
    return null;
  }
}

exports.ensureDefaultAdmin = ensureDefaultAdmin;

exports.login = async (req, res) => {
  const email = text(req.body?.email);
  const password = text(req.body?.password);
  const role = text(req.body?.role);
  if (!email || !password) return res.status(400).json({ error: 'email+password required' });
  try {
    const envAdminEmail = getAdminEmail();
    const envAdminPassword = getAdminPassword();
    const inputEmail = String(email).trim().toLowerCase();

    let user = await prisma.user.findUnique({ where: { email: inputEmail } });

    if (!user && inputEmail === envAdminEmail) {
      user = await ensureDefaultAdmin();
    }

    if (!user) return res.status(401).json({ error: 'invalid credentials' });

    const isConfiguredAdmin = Boolean(envAdminEmail && envAdminPassword)
      && inputEmail === envAdminEmail
      && String(password).trim() === envAdminPassword;

    if (isConfiguredAdmin) {
      const hashed = await bcrypt.hash(password, 10);
      user = await prisma.user.update({
        where: { id: user.id },
        data: { role: 'ADMIN', password: hashed, verified: true },
      });
    }

    const match = await bcrypt.compare(password, user.password);
    if (!match && !isConfiguredAdmin) {
      return res.status(401).json({ error: 'invalid credentials' });
    }

    const requestedRole = normalizeRole(role);
    if (requestedRole === 'ADMIN' && effectiveRole(user) !== 'ADMIN') {
      return res.status(403).json({ error: 'This account is not an admin account.' });
    }
    if (requestedRole && effectiveRole(user) !== requestedRole) {
      return res.status(403).json({ error: 'selected role does not match this account' });
    }

    const updatedUser = await prisma.user.update({
      where: { id: user.id },
      data: {
        lastLoginAt: new Date(),
        loginCount: { increment: 1 },
      },
    });

    const userWithBadge = await syncUserBadge(updatedUser.id);
    const token = signToken(userWithBadge || updatedUser);
    return res.json({ token, user: serializeUser(userWithBadge || updatedUser) });
  } catch (err) {
    console.error(err);
    if (isDatabaseConnectionError(err)) {
      return sendDatabaseConnectionError(res, err);
    }
    return res.status(500).json({ error: 'server error' });
  }
};

exports.me = async (req, res) => {
  const auth = req.headers.authorization;
  if (!auth) return res.status(401).json({ error: 'auth required' });
  const token = auth.replace('Bearer ', '');
  try {
    const payload = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });
    const user = await syncUserBadge(payload.sub);
    if (!user) return res.status(404).json({ error: 'not found' });
    return res.json({ user: serializeUser(user) });
  } catch (err) {
    return res.status(401).json({ error: 'invalid token' });
  }
};

exports.forgotPassword = async (req, res) => {
  const email = text(req.body?.email).trim().toLowerCase();
  if (!email) return res.status(400).json({ error: 'email required' });
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return res.json({ ok: true }); // don't reveal existence
  const token = uuidv4();
  const expires = new Date(Date.now() + 3600 * 1000);
  await prisma.resetToken.create({ data: { token, userId: user.id, expiresAt: expires } });
  const resetUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/reset?token=${token}`;
  console.log('Password reset URL (dev):', resetUrl);
  return res.json({ ok: true });
};

exports.resetPassword = async (req, res) => {
  const token = text(req.body?.token);
  const password = text(req.body?.password);
  if (!token || !password) return res.status(400).json({ error: 'token+password required' });
  if (password.length < MIN_PASSWORD_LENGTH || password.length > 200) return res.status(400).json({ error: `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.` });
  const record = await prisma.resetToken.findUnique({ where: { token } });
  if (!record || record.expiresAt < new Date()) return res.status(400).json({ error: 'invalid or expired' });
  const hashed = await bcrypt.hash(password, 10);
  await prisma.user.update({ where: { id: record.userId }, data: { password: hashed } });
  await prisma.resetToken.delete({ where: { id: record.id } });
  return res.json({ ok: true });
};

exports.listStudents = async (req, res) => {
  try {
    const students = filterByScope(req, await prisma.user.findMany({
      where: { role: 'USER' },
      orderBy: [{ lastLoginAt: 'desc' }, { createdAt: 'desc' }],
    }));
    const studentsWithBadges = await syncBadgesForUsers(students);

    return res.json({
      students: studentsWithBadges.map((student) => ({
        ...serializeUser(student),
        status: student.lastLoginAt ? 'Logged In' : 'Registered',
      })),
    });
  } catch (err) {
    console.error(err);
    if (isDatabaseConnectionError(err)) {
      return sendDatabaseConnectionError(res, err);
    }
    return res.status(500).json({ error: 'server error' });
  }
};


// DELETE /api/auth/students/:id — permanently deletes a student account and everything recorded
// for it (practice, tests, results, feedback, AI interviews, notifications). The main admin can
// delete any student; a college admin only students of their own college.
exports.deleteStudent = async (req, res) => {
  try {
    const student = await prisma.user.findUnique({ where: { id: String(req.params.id) } });
    if (!student) return res.status(404).json({ error: 'Student not found.' });
    const ownCollege = Boolean(req.user.collegeId) && String(student.collegeId || '') === String(req.user.collegeId);
    if (!isSuperAdmin(req.user) && !ownCollege) return res.status(404).json({ error: 'Student not found.' });
    if (effectiveRole(student) !== 'USER') return res.status(400).json({ error: 'Only student accounts can be deleted here.' });

    const { idForms } = require('../lib/collegeScope');
    const ids = idForms([student.id]);
    const removed = {};
    for (const name of ['submission', 'testAttempt', 'assessmentSubmission', 'testFeedback', 'aiHireInterview', 'aiHireAnswer', 'notification', 'verificationToken', 'resetToken']) {
      const result = await (await prisma[name].collection()).deleteMany({ userId: { $in: ids } });
      removed[name] = result.deletedCount;
    }
    // Keep uploaded class lists, but forget that this person joined.
    await (await prisma.collegeRoster.collection()).updateMany({ joinedUserId: { $in: ids } }, { $set: { joinedUserId: null } });
    await prisma.user.delete({ where: { id: student.id } });
    console.log(`[admin] ${req.user.email} deleted student ${student.email}`, removed);
    return res.json({ deleted: true, email: student.email, removed });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Could not delete the student.' });
  }
};
