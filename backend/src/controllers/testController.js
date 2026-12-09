const crypto = require('crypto');
const prisma = require('../prismaClient');
const { normalizeDifficulty, serializeProblem, toClientDifficulty } = require('../lib/problemHelpers');
const { buildAssignmentReport } = require('../lib/testReportService');
const { canAccessCollege, filterByScope, resolveNewRecordCollege } = require('../lib/collegeScope');

// A test can be started again after it ends. Only attempts/submissions made since the
// current start count, so students get a fresh attempt each time the admin restarts it.
function inCurrentRun(record, assignment, field = 'startedAt') {
  if (!record) return false;
  if (!assignment?.startsAt) return true;
  return new Date(record[field]).getTime() >= new Date(assignment.startsAt).getTime();
}

// Each test has a short code students can type on the /code page to open it.
// No 0/O or 1/I, so codes read out loud or copied by hand are not mistyped.
const ACCESS_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ACCESS_CODE_LENGTH = 6;

function normalizeAccessCode(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

async function generateUniqueAccessCode() {
  for (let tries = 0; tries < 20; tries += 1) {
    let code = '';
    for (let i = 0; i < ACCESS_CODE_LENGTH; i += 1) {
      code += ACCESS_CODE_ALPHABET[crypto.randomInt(ACCESS_CODE_ALPHABET.length)];
    }
    const taken = await prisma.testAssignment.findFirst({ where: { accessCode: code }, select: { id: true } });
    if (!taken) return code;
  }
  throw new Error('could not generate a unique test code');
}

// Tests made before codes existed get one the first time an admin lists them.
async function ensureAccessCodes(assignments) {
  for (const assignment of assignments) {
    if (assignment.accessCode) continue;
    const accessCode = await generateUniqueAccessCode();
    await prisma.testAssignment.update({ where: { id: assignment.id }, data: { accessCode } });
    assignment.accessCode = accessCode;
  }
  return assignments;
}

function serializeAssignment(assignment, problems = [], attempt = null, { includeCode = true } = {}) {
  return {
    id: assignment.id,
    title: assignment.title,
    accessCode: includeCode ? (assignment.accessCode || null) : undefined,
    difficulty: assignment.difficulty ? toClientDifficulty(assignment.difficulty) : null,
    dbDifficulty: assignment.difficulty || null,
    durationMinutes: assignment.durationMinutes,
    status: assignment.status,
    collegeId: assignment.collegeId ? String(assignment.collegeId) : null,
    problemIds: assignment.problemIds || [],
    questionCount: Array.isArray(assignment.problemIds) ? assignment.problemIds.length : 0,
    createdById: assignment.createdById,
    startsAt: assignment.startsAt,
    endsAt: assignment.endsAt,
    createdAt: assignment.createdAt,
    updatedAt: assignment.updatedAt,
    problems,
    attempt,
  };
}

async function closeExpiredAssignments() {
  const now = new Date();
  const { count } = await prisma.testAssignment.updateMany({
    where: {
      status: 'LIVE',
      endsAt: { lt: now },
    },
    data: {
      status: 'ENDED',
    },
  });
  if (count) invalidateLiveSnapshot();
}

// Every student polls /api/tests/active. The live tests and their questions are the same for all
// of them, so they are built once and shared for a few seconds; only each student's own attempt is
// looked up per request. Any change to tests (admin actions, a test going live or ending) clears it.
const LIVE_SNAPSHOT_MS = 5000;
let liveSnapshot = { builtAt: 0, data: null, pending: null };

function invalidateLiveSnapshot() {
  liveSnapshot = { builtAt: 0, data: null, pending: null };
}

async function getLiveSnapshot() {
  if (liveSnapshot.data && Date.now() - liveSnapshot.builtAt < LIVE_SNAPSHOT_MS) return liveSnapshot.data;
  if (liveSnapshot.pending) return liveSnapshot.pending;

  const pending = (async () => {
    const assignments = await prisma.testAssignment.findMany({
      where: { status: 'LIVE' },
      orderBy: [{ createdAt: 'desc' }],
    });
    const uniqueProblemIds = [...new Set(assignments.flatMap((assignment) => assignment.problemIds || []))];
    const problems = uniqueProblemIds.length
      ? await prisma.problem.findMany({ where: { id: { in: uniqueProblemIds } } })
      : [];
    const problemsById = new Map(problems.map((problem) => [problem.id, problem]));
    const problemsFor = (assignment, isCandidate) => (assignment.problemIds || [])
      .map((problemId) => problemsById.get(problemId))
      .filter(Boolean)
      .map((problem) => serializeProblem(problem, { includeContent: true, isCandidate }));

    const upcoming = await prisma.testAssignment.findMany({
      where: { status: 'SCHEDULED' },
      select: { id: true, startsAt: true, collegeId: true },
    });

    return {
      assignments,
      candidateProblems: new Map(assignments.map((assignment) => [assignment.id, problemsFor(assignment, true)])),
      staffProblems: new Map(assignments.map((assignment) => [assignment.id, problemsFor(assignment, false)])),
      upcoming,
    };
  })();

  liveSnapshot = { ...liveSnapshot, pending };
  try {
    const data = await pending;
    if (liveSnapshot.pending === pending) liveSnapshot = { builtAt: Date.now(), data, pending: null };
    return data;
  } catch (error) {
    if (liveSnapshot.pending === pending) liveSnapshot = { ...liveSnapshot, pending: null };
    throw error;
  }
}

// Students are no longer sent "test started" notifications (they went to every student for every
// college's test). Kept as a no-op so the callers stay unchanged.
async function notifyStudents() {
  return 0;
}

// The DB wrapper's updates are read-then-write, so activation runs one at a time
// to avoid going live (and notifying students) twice for the same test.
let activationInFlight = null;

async function activateScheduledAssignments() {
  if (activationInFlight) return activationInFlight;

  activationInFlight = (async () => {
    const now = new Date();
    const due = await prisma.testAssignment.findMany({
      where: {
        status: 'SCHEDULED',
        startsAt: { lte: now },
      },
    });

    for (const assignment of due) {
      // The whole window passed while the server was down: end it without telling students it started.
      if (assignment.endsAt && new Date(assignment.endsAt) <= now) {
        await prisma.testAssignment.update({
          where: { id: assignment.id },
          data: { status: 'ENDED' },
        });
        continue;
      }

      await prisma.testAssignment.update({
        where: { id: assignment.id },
        data: { status: 'LIVE' },
      });
      await notifyStudents({
        type: 'TEST_STARTED',
        title: `Test started: ${assignment.title}`,
        message: `Your assigned coding test "${assignment.title}" is now live. The timer has started.`,
        assignmentId: assignment.id,
      });
    }
    if (due.length) invalidateLiveSnapshot();
  })();

  try {
    await activationInFlight;
  } finally {
    activationInFlight = null;
  }
}

// Called on most test requests (and every 5s by the server); at most one run every few seconds,
// and requests arriving while one runs wait for it instead of starting another.
const STATUS_REFRESH_MS = 3000;
let lastStatusRefreshAt = 0;
let statusRefreshInFlight = null;

async function refreshAssignmentStatuses({ force = false } = {}) {
  if (statusRefreshInFlight) return statusRefreshInFlight;
  if (!force && Date.now() - lastStatusRefreshAt < STATUS_REFRESH_MS) return undefined;

  statusRefreshInFlight = (async () => {
    await activateScheduledAssignments();
    await closeExpiredAssignments();
  })();
  try {
    return await statusRefreshInFlight;
  } finally {
    lastStatusRefreshAt = Date.now();
    statusRefreshInFlight = null;
  }
}

async function loadAssignmentsWithProblems(where = {}, options = {}) {
  const assignments = await prisma.testAssignment.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }],
  });
  // Only staff see codes; they are filled in for older tests here.
  if (!options.isCandidate) await ensureAccessCodes(assignments);

  const uniqueProblemIds = [...new Set(assignments.flatMap((assignment) => assignment.problemIds || []))];
  const problems = uniqueProblemIds.length
    ? await prisma.problem.findMany({ where: { id: { in: uniqueProblemIds } } })
    : [];
  const problemsById = new Map(problems.map((problem) => [problem.id, problem]));
  const attempts = options.userId && assignments.length
    ? await prisma.testAttempt.findMany({
      where: {
        userId: options.userId,
        assignmentId: { in: assignments.map((assignment) => assignment.id) },
      },
      orderBy: [{ startedAt: 'desc' }],
    })
    : [];
  const assignmentById = new Map(assignments.map((assignment) => [assignment.id, assignment]));
  const attemptByAssignmentId = new Map();
  attempts.forEach((attempt) => {
    if (!inCurrentRun(attempt, assignmentById.get(attempt.assignmentId))) return;
    if (!attemptByAssignmentId.has(attempt.assignmentId)) {
      attemptByAssignmentId.set(attempt.assignmentId, attempt);
    }
  });

  return assignments.map((assignment) => {
    const orderedProblems = (assignment.problemIds || [])
      .map((problemId) => problemsById.get(problemId))
      .filter(Boolean)
      .map((problem) => serializeProblem(problem, { includeContent: true, isCandidate: Boolean(options.isCandidate) }));

    return serializeAssignment(
      assignment,
      orderedProblems,
      attemptByAssignmentId.get(assignment.id) || null,
      { includeCode: !options.isCandidate },
    );
  });
}

exports.list = async (req, res) => {
  try {
    await refreshAssignmentStatuses();
    const isCandidate = req.user?.role !== 'ADMIN' && req.user?.role !== 'SETTER';
    const assignments = filterByScope(req, await loadAssignmentsWithProblems({}, { isCandidate }));
    return res.json({ assignments });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

exports.active = async (req, res) => {
  try {
    await refreshAssignmentStatuses();
    const isCandidate = req.user?.role !== 'ADMIN' && req.user?.role !== 'SETTER';
    const fullSnapshot = await getLiveSnapshot();
    // Students see their own college's tests; admins see the college(s) they manage.
    const inScope = (assignment) => (req.user?.role === 'ADMIN'
      ? filterByScope(req, [assignment]).length > 0
      : canAccessCollege(req.user, assignment.collegeId));
    const nextStartsAt = fullSnapshot.upcoming
      .filter(inScope)
      .map((assignment) => new Date(assignment.startsAt).getTime())
      .filter(Number.isFinite)
      .sort((a, b) => a - b)[0];
    const snapshot = {
      ...fullSnapshot,
      assignments: fullSnapshot.assignments.filter(inScope),
      nextStartsAt: nextStartsAt ? new Date(nextStartsAt).toISOString() : null,
    };

    // The student's own attempt per live test (the page only needs its status).
    const attemptByAssignmentId = new Map();
    if (req.user?.role === 'USER' && snapshot.assignments.length) {
      const assignmentById = new Map(snapshot.assignments.map((assignment) => [assignment.id, assignment]));
      const attempts = await prisma.testAttempt.findMany({
        where: {
          userId: req.user.id,
          assignmentId: { in: snapshot.assignments.map((assignment) => assignment.id) },
        },
        orderBy: [{ startedAt: 'desc' }],
        select: {
          id: true, userId: true, assignmentId: true, status: true, startedAt: true, finishedAt: true,
          submittedAt: true, createdAt: true, interruptionCount: true, finishReason: true,
        },
      });
      attempts.forEach((attempt) => {
        if (!inCurrentRun(attempt, assignmentById.get(attempt.assignmentId))) return;
        if (!attemptByAssignmentId.has(attempt.assignmentId)) attemptByAssignmentId.set(attempt.assignmentId, attempt);
      });
    }

    const problemsByAssignment = isCandidate ? snapshot.candidateProblems : snapshot.staffProblems;
    const assignments = snapshot.assignments.map((assignment) => serializeAssignment(
      assignment,
      problemsByAssignment.get(assignment.id) || [],
      attemptByAssignmentId.get(assignment.id) || null,
      { includeCode: !isCandidate },
    ));
    return res.json({
      assignment: assignments[0] || null,
      assignments,
      nextStartsAt: snapshot.nextStartsAt,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

exports.create = async (req, res) => {
  try {
    const title = String(req.body?.title || '').trim();
    const durationMinutes = Math.max(1, Number(req.body?.durationMinutes || req.body?.duration || 0));
    const difficulty = req.body?.difficulty ? normalizeDifficulty(req.body.difficulty) : null;
    const rawProblemIds = Array.isArray(req.body?.problemIds) ? req.body.problemIds : [];
    const problemIds = rawProblemIds
      .map((problemId) => String(problemId || '').trim())
      .filter(Boolean);

    if (!title) return res.status(400).json({ error: 'title required' });
    if (!problemIds.length) return res.status(400).json({ error: 'at least one problem is required' });
    if (!Number.isFinite(durationMinutes) || durationMinutes < 1) {
      return res.status(400).json({ error: 'valid duration required' });
    }

    const { collegeId, error: collegeError } = await resolveNewRecordCollege(req, req.body?.collegeId);
    if (collegeError) return res.status(400).json({ error: collegeError });

    const availableProblems = await prisma.problem.findMany({
      where: { id: { in: problemIds } },
      select: { id: true },
    });
    if (availableProblems.length !== problemIds.length) {
      return res.status(400).json({ error: 'one or more selected problems do not exist' });
    }

    const assignment = await prisma.testAssignment.create({
      data: {
        title,
        difficulty,
        durationMinutes,
        problemIds,
        accessCode: await generateUniqueAccessCode(),
        ...(collegeId ? { collegeId } : {}),
        createdById: req.user.id,
      },
    });

    const [fullAssignment] = await loadAssignmentsWithProblems({ id: assignment.id });
    return res.status(201).json({ assignment: fullAssignment });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

exports.start = async (req, res) => {
  try {
    await refreshAssignmentStatuses({ force: true });

    const { id } = req.params;
    const assignment = await prisma.testAssignment.findUnique({ where: { id } });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) return res.status(404).json({ error: 'assignment not found' });
    if (!assignment.problemIds?.length) {
      return res.status(400).json({ error: 'assignment must contain at least one problem' });
    }

    const now = new Date();
    const endsAt = new Date(now.getTime() + (assignment.durationMinutes * 60 * 1000));

    const startedAssignment = await prisma.testAssignment.update({
      where: { id },
      data: {
        status: 'LIVE',
        startsAt: now,
        endsAt,
      },
    });

    const notifiedStudents = await notifyStudents({
      type: 'TEST_STARTED',
      title: `Test started: ${startedAssignment.title}`,
      message: `Your assigned coding test "${startedAssignment.title}" is now live. The timer has started.`,
      assignmentId: startedAssignment.id,
    });

    const [fullAssignment] = await loadAssignmentsWithProblems({ id: startedAssignment.id });
    return res.json({
      assignment: fullAssignment,
      notifiedStudents,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

exports.schedule = async (req, res) => {
  try {
    await refreshAssignmentStatuses({ force: true });

    const { id } = req.params;
    const assignment = await prisma.testAssignment.findUnique({ where: { id } });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) return res.status(404).json({ error: 'assignment not found' });
    if (!assignment.problemIds?.length) {
      return res.status(400).json({ error: 'assignment must contain at least one problem' });
    }
    if (assignment.status === 'LIVE') {
      return res.status(400).json({ error: 'this test is already live' });
    }

    let startsAt = new Date(req.body?.startsAt);
    if (Number.isNaN(startsAt.getTime())) {
      return res.status(400).json({ error: 'valid start date and time required' });
    }
    // A start time that is now or already past means "open it right away" (kept open until endsAt).
    const startsNow = startsAt.getTime() <= Date.now();
    if (startsNow) startsAt = new Date();

    // The duration stays what the admin set (each student's time). An optional end time only
    // closes the window in which students can take the test.
    let endsAt = new Date(startsAt.getTime() + (assignment.durationMinutes * 60 * 1000));
    if (req.body?.endsAt) {
      endsAt = new Date(req.body.endsAt);
      if (Number.isNaN(endsAt.getTime())) {
        return res.status(400).json({ error: 'valid end date and time required' });
      }
      if (endsAt.getTime() <= startsAt.getTime()) {
        return res.status(400).json({ error: 'end time must be after the start time' });
      }
    }

    if (endsAt.getTime() <= Date.now()) {
      return res.status(400).json({ error: 'end time must be in the future' });
    }

    const scheduledAssignment = await prisma.testAssignment.update({
      where: { id },
      data: {
        status: startsNow ? 'LIVE' : 'SCHEDULED',
        startsAt,
        endsAt,
      },
    });

    let notifiedStudents = 0;
    if (startsNow) {
      notifiedStudents = await notifyStudents({
        type: 'TEST_STARTED',
        title: `Test started: ${scheduledAssignment.title}`,
        message: `Your assigned coding test "${scheduledAssignment.title}" is now live.`,
        assignmentId: scheduledAssignment.id,
      });
    }

    const [fullAssignment] = await loadAssignmentsWithProblems({ id: scheduledAssignment.id });
    return res.json({ assignment: fullAssignment, startedNow: startsNow, notifiedStudents });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

// PUT /api/tests/:id — edit a test. Title, level and duration can always change. Draft and
// scheduled tests can also change their start/end time and questions; a live test can change its
// end time (to extend or shorten it) but not its start or questions.
exports.update = async (req, res) => {
  try {
    await refreshAssignmentStatuses({ force: true });
    const { id } = req.params;
    const assignment = await prisma.testAssignment.findUnique({ where: { id } });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) return res.status(404).json({ error: 'assignment not found' });
    const body = req.body || {};
    const status = assignment.status || 'DRAFT';
    const editable = status === 'DRAFT' || status === 'SCHEDULED';
    const data = {};

    if (body.title !== undefined) {
      const title = String(body.title || '').trim().slice(0, 200);
      if (!title) return res.status(400).json({ error: 'Enter a test title.' });
      data.title = title;
    }
    if (body.difficulty !== undefined && body.difficulty !== null && body.difficulty !== '') {
      data.difficulty = normalizeDifficulty(body.difficulty);
    }
    let durationMinutes = assignment.durationMinutes;
    if (body.durationMinutes !== undefined) {
      durationMinutes = Math.round(Number(body.durationMinutes));
      if (!Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
        return res.status(400).json({ error: 'Duration must be between 1 and 1440 minutes.' });
      }
      data.durationMinutes = durationMinutes;
    }

    if (Array.isArray(body.problemIds)) {
      const problemIds = [...new Set(body.problemIds.map((value) => String(value || '').trim()).filter(Boolean))];
      const same = problemIds.length === (assignment.problemIds || []).length && problemIds.every((value, i) => value === String(assignment.problemIds[i]));
      if (!same) {
        if (!editable) return res.status(400).json({ error: 'Questions cannot change once the test is live or has ended.' });
        if (!problemIds.length) return res.status(400).json({ error: 'Keep at least one question in the test.' });
        const found = await prisma.problem.findMany({ where: { id: { in: problemIds } }, select: { id: true } });
        if (found.length !== problemIds.length) return res.status(400).json({ error: 'One or more selected questions no longer exist.' });
        data.problemIds = problemIds;
      }
    }

    const hasStart = body.startsAt !== undefined && body.startsAt !== null && body.startsAt !== '';
    const hasEnd = body.endsAt !== undefined && body.endsAt !== null && body.endsAt !== '';
    let startedNow = false;
    if (body.unschedule === true && status === 'SCHEDULED') {
      Object.assign(data, { status: 'DRAFT', startsAt: null, endsAt: null });
    } else if (hasStart) {
      if (!editable) return res.status(400).json({ error: status === 'LIVE' ? 'This test has already started, so its start time cannot change. You can change the end time.' : 'This test has ended. Use Start now to run it again.' });
      let startsAt = new Date(body.startsAt);
      if (Number.isNaN(startsAt.getTime())) return res.status(400).json({ error: 'Enter a valid start date and time.' });
      startedNow = startsAt.getTime() <= Date.now();
      if (startedNow) startsAt = new Date();
      let endsAt = new Date(startsAt.getTime() + durationMinutes * 60000);
      if (hasEnd) {
        endsAt = new Date(body.endsAt);
        if (Number.isNaN(endsAt.getTime())) return res.status(400).json({ error: 'Enter a valid end date and time.' });
        if (endsAt.getTime() <= startsAt.getTime()) return res.status(400).json({ error: 'The end time must be after the start time.' });
      }
      if (endsAt.getTime() <= Date.now()) return res.status(400).json({ error: 'The end time must be in the future.' });
      Object.assign(data, { startsAt, endsAt, status: startedNow ? 'LIVE' : 'SCHEDULED' });
    } else if (hasEnd || (data.durationMinutes && status !== 'DRAFT' && status !== 'ENDED')) {
      if (status === 'ENDED') return res.status(400).json({ error: 'This test has ended. Use Start now to run it again.' });
      if (!assignment.startsAt) return res.status(400).json({ error: 'Set a start date and time first.' });
      const startsAt = new Date(assignment.startsAt);
      let endsAt;
      if (hasEnd) {
        endsAt = new Date(body.endsAt);
        if (Number.isNaN(endsAt.getTime())) return res.status(400).json({ error: 'Enter a valid end date and time.' });
      } else {
        // Only the duration changed: a window that was exactly "start + duration" moves with it.
        const oldEnd = assignment.endsAt ? new Date(assignment.endsAt).getTime() : null;
        const tiedToDuration = !oldEnd || Math.abs(oldEnd - (startsAt.getTime() + assignment.durationMinutes * 60000)) < 60000;
        endsAt = tiedToDuration ? new Date(startsAt.getTime() + durationMinutes * 60000) : new Date(oldEnd);
      }
      if (endsAt.getTime() <= startsAt.getTime()) return res.status(400).json({ error: 'The end time must be after the start time.' });
      if (endsAt.getTime() <= Date.now()) return res.status(400).json({ error: 'The end time must be in the future. To finish the test now, use Stop test.' });
      data.endsAt = endsAt;
    }

    if (!Object.keys(data).length) {
      const [unchanged] = await loadAssignmentsWithProblems({ id });
      return res.json({ assignment: unchanged, changed: false });
    }
    const updated = await prisma.testAssignment.update({ where: { id }, data });
    let notifiedStudents = 0;
    if (startedNow) {
      notifiedStudents = await notifyStudents({
        type: 'TEST_STARTED',
        title: `Test started: ${updated.title}`,
        message: `Your assigned coding test "${updated.title}" is now live.`,
        assignmentId: updated.id,
      });
    }
    const [fullAssignment] = await loadAssignmentsWithProblems({ id });
    return res.json({ assignment: fullAssignment, changed: true, startedNow, notifiedStudents });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

exports.unschedule = async (req, res) => {
  try {
    await refreshAssignmentStatuses({ force: true });

    const { id } = req.params;
    const assignment = await prisma.testAssignment.findUnique({ where: { id } });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) return res.status(404).json({ error: 'assignment not found' });
    if (assignment.status !== 'SCHEDULED') {
      return res.status(400).json({ error: 'only a scheduled test can be cancelled' });
    }

    const draftAssignment = await prisma.testAssignment.update({
      where: { id },
      data: {
        status: 'DRAFT',
        startsAt: null,
        endsAt: null,
      },
    });

    const [fullAssignment] = await loadAssignmentsWithProblems({ id: draftAssignment.id });
    return res.json({ assignment: fullAssignment });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

// What a shared test link or code should do for this student
// (no questions included, so it is safe for scheduled tests too).
async function buildTestInfo(assignment, userId) {
  const latest = await getAttemptOrNull(assignment.id, userId);
  const attempt = inCurrentRun(latest, assignment) ? latest : null;
  return {
    id: assignment.id,
    title: assignment.title,
    status: assignment.status,
    startsAt: assignment.startsAt,
    endsAt: assignment.endsAt,
    durationMinutes: assignment.durationMinutes,
    questionCount: Array.isArray(assignment.problemIds) ? assignment.problemIds.length : 0,
    attemptStatus: attempt?.status || null,
    attemptUsed: Boolean(attempt && attempt.status !== 'IN_PROGRESS'),
  };
}

// GET /api/tests/:id/info
exports.info = async (req, res) => {
  try {
    await refreshAssignmentStatuses();

    const assignment = await prisma.testAssignment.findUnique({ where: { id: req.params.id } });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) return res.status(404).json({ error: 'test not found' });

    return res.json({ test: await buildTestInfo(assignment, req.user.id) });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

// Wrong codes are limited per user so codes cannot be guessed by trying many in a row.
const CODE_TRY_WINDOW_MS = 10 * 60 * 1000;
const CODE_TRY_LIMIT = 15;
const codeTries = new Map();

function tooManyCodeTries(userId) {
  const now = Date.now();
  const recent = (codeTries.get(userId) || []).filter((at) => now - at < CODE_TRY_WINDOW_MS);
  codeTries.set(userId, recent);
  return recent.length >= CODE_TRY_LIMIT;
}

function recordWrongCode(userId) {
  codeTries.set(userId, [...(codeTries.get(userId) || []), Date.now()]);
}

// GET /api/tests/code/:code — finds the test a student typed the code of.
exports.findByCode = async (req, res) => {
  try {
    const userId = String(req.user.id);
    if (tooManyCodeTries(userId)) {
      return res.status(429).json({ error: 'Too many wrong codes. Please wait a few minutes and try again.' });
    }

    const code = normalizeAccessCode(req.params.code);
    if (code.length !== ACCESS_CODE_LENGTH) {
      recordWrongCode(userId);
      return res.status(404).json({ error: 'No test has this code. Check it and try again.' });
    }

    await refreshAssignmentStatuses();
    const assignment = await prisma.testAssignment.findFirst({ where: { accessCode: code } });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) {
      recordWrongCode(userId);
      return res.status(404).json({ error: 'No test has this code. Check it and try again.' });
    }

    return res.json({ test: await buildTestInfo(assignment, req.user.id) });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

// DELETE /api/tests/:id — removes a test and everything recorded for it
// (attempts, submitted answers/scores, notifications, feedback). Live tests must be stopped first.
exports.remove = async (req, res) => {
  try {
    const { id } = req.params;
    const assignment = await prisma.testAssignment.findUnique({ where: { id } });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) return res.status(404).json({ error: 'test not found' });
    if (assignment.status === 'LIVE') {
      return res.status(400).json({ error: 'stop the live test before deleting it' });
    }

    const where = { assignmentId: id };
    const [attempts, submissions, notifications, feedback] = await Promise.all([
      prisma.testAttempt.deleteMany({ where }),
      prisma.assessmentSubmission.deleteMany({ where }),
      prisma.notification.deleteMany({ where }),
      prisma.testFeedback.deleteMany({ where }),
    ]);
    await prisma.testAssignment.delete({ where: { id } });

    return res.json({
      deleted: true,
      removed: {
        attempts: attempts.count,
        submissions: submissions.count,
        notifications: notifications.count,
        feedback: feedback.count,
      },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

exports.refreshAssignmentStatuses = refreshAssignmentStatuses;
exports.inCurrentRun = inCurrentRun;
exports.invalidateLiveSnapshot = invalidateLiveSnapshot;

exports.stop = async (req, res) => {
  try {
    await refreshAssignmentStatuses({ force: true });

    const { id } = req.params;
    const assignment = await prisma.testAssignment.findUnique({ where: { id } });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) return res.status(404).json({ error: 'assignment not found' });
    if (assignment.status !== 'LIVE') {
      return res.status(400).json({ error: 'only a live test can be stopped' });
    }

    const now = new Date();
    const stoppedAssignment = await prisma.testAssignment.update({
      where: { id },
      data: {
        status: 'ENDED',
        endsAt: now,
      },
    });

    const [fullAssignment] = await loadAssignmentsWithProblems({ id: stoppedAssignment.id });
    return res.json({
      assignment: fullAssignment,
      notifiedStudents: 0,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

async function getAttemptOrNull(assignmentId, userId) {
  return prisma.testAttempt.findFirst({
    where: { assignmentId, userId },
    orderBy: [{ startedAt: 'desc' }],
  });
}

exports.startAttempt = async (req, res) => {
  try {
    const { id } = req.params;
    const assignment = await prisma.testAssignment.findUnique({ where: { id } });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) return res.status(404).json({ error: 'assignment not found' });
    if (assignment.status !== 'LIVE') {
      return res.status(400).json({ error: 'test assignment is not currently live' });
    }

    const now = new Date();
    const durationMs = (assignment.durationMinutes || 60) * 60 * 1000;
    const endsAt = assignment.endsAt ? new Date(assignment.endsAt).toISOString() : new Date(now.getTime() + durationMs).toISOString();

    const latest = await getAttemptOrNull(id, req.user.id);
    const existing = inCurrentRun(latest, assignment) ? latest : null;
    if (existing) {
      if (existing.status === 'IN_PROGRESS') {
        return res.json({ attempt: { ...existing, endsAt } });
      }
      return res.status(409).json({
        error: 'test already attempted by this user',
        attempt: { ...existing, endsAt },
      });
    }

    const attempt = await prisma.testAttempt.create({
      data: {
        assignmentId: id,
        userId: req.user.id,
        startedAt: now,
        status: 'IN_PROGRESS',
      },
    });
    return res.status(201).json({ attempt: { ...attempt, endsAt } });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

exports.recordInterruption = async (req, res) => {
  try {
    const { id } = req.params;
    const reason = String(req.body?.reason || 'Security interruption').trim();
    const attempt = await getAttemptOrNull(id, req.user.id);
    if (!attempt) return res.status(404).json({ error: 'attempt not found' });

    const interruptions = Array.isArray(attempt.interruptions) ? attempt.interruptions : [];
    const nextAttempt = await prisma.testAttempt.update({
      where: { id: attempt.id },
      data: {
        interruptionCount: Number(attempt.interruptionCount || 0) + 1,
        interruptions: [
          ...interruptions,
          { reason, at: new Date().toISOString() },
        ],
      },
    });
    return res.json({ attempt: nextAttempt });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

exports.finishAttempt = async (req, res) => {
  try {
    const { id } = req.params;
    const reason = String(req.body?.reason || 'Submitted').trim();
    const interrupted = Boolean(req.body?.interrupted);
    const attempt = await getAttemptOrNull(id, req.user.id);
    if (!attempt) return res.status(404).json({ error: 'attempt not found' });

    const finishedAttempt = await prisma.testAttempt.update({
      where: { id: attempt.id },
      data: {
        finishedAt: new Date(),
        status: interrupted ? 'INTERRUPTED' : 'COMPLETED',
        finishReason: reason,
      },
    });
    return res.json({ attempt: finishedAttempt });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};

exports.report = async (req, res) => {
  try {
    const { id } = req.params;
    const assignment = await prisma.testAssignment.findUnique({ where: { id } });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) return res.status(404).json({ error: 'assignment not found' });
    const report = await buildAssignmentReport(assignment);
    return res.json({ report });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
};
