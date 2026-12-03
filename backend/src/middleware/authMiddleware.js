const jwt = require('jsonwebtoken');
const prisma = require('../prismaClient');
const { effectiveRole } = require('../lib/adminConfig');

const { getJwtSecret } = require('../lib/security');

async function requireAuth(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth) return res.status(401).json({ error: 'auth required' });
  const token = auth.replace('Bearer ', '');
  try {
    const payload = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) return res.status(401).json({ error: 'invalid user' });
    // Only the ADMIN_EMAIL account keeps admin rights; any other ADMIN account acts as a student.
    req.user = { ...user, role: effectiveRole(user) };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'invalid token' });
  }
}

// Like requireAuth, but a missing or bad token just means "not logged in" (req.user stays unset).
async function optionalAuth(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth) return next();
  try {
    const payload = jwt.verify(auth.replace('Bearer ', ''), getJwtSecret(), { algorithms: ['HS256'] });
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (user) req.user = { ...user, role: effectiveRole(user) };
  } catch {
    // Treated as a visitor.
  }
  return next();
}

function isStaff(user) {
  const role = String(user?.role || '').toUpperCase();
  return role === 'ADMIN' || role === 'SETTER';
}

function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'auth required' });
    const targetRole = String(role || '').toUpperCase();
    const userRole = String(req.user.role || '').toUpperCase();
    if (userRole !== targetRole && userRole !== 'ADMIN') return res.status(403).json({ error: 'forbidden' });
    next();
  };
}

module.exports = { requireAuth, requireRole, optionalAuth, isStaff };
