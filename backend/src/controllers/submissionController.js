const prisma = require('../prismaClient');
const { executeSubmission } = require('../lib/executionService');
const { getBadgePresentation, resolveBadgeForSolvedCount, syncUserBadge } = require('../lib/badgeService');
const { computeStreak, calendarFromCounts } = require('../lib/streakService');
const { canAccessCollege, scopeCollegeId, collegeKey } = require('../lib/collegeScope');
const { gradeWebProject } = require('../lib/webGrader');
const { normalizeWebFiles } = require('../lib/problemHelpers');
const LEVEL_LABELS = {
  0: 'No Submission',
  1: 'Easy',
  2: 'Medium',
  3: 'Hard',
};
const AVATAR_GRADIENTS = [
  ['#f6c453', '#ff8f5c'],
  ['#d9dde6', '#8f98a8'],
  ['#c88a56', '#8f5a3a'],
  ['#7c6af7', '#4fd1c5'],
  ['#56ccf2', '#2f80ed'],
  ['#ff7eb3', '#ff758c'],
  ['#11998e', '#38ef7d'],
  ['#f2994a', '#f2c94c'],
];

function parseRuntimeMs(runtime) {
  const match = String(runtime || '').match(/(\d+)/);
  if (!match) return null;

  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function resolveSubmissionStatus(tests) {
  const normalizedTests = Array.isArray(tests) ? tests : [];
  if (normalizedTests.length && normalizedTests.every((test) => test.status === 'pass')) {
    return 'ACCEPTED';
  }

  if (normalizedTests.some((test) => test.status === 'error')) {
    return 'RUNTIME_ERROR';
  }

  return 'WRONG_ANSWER';
}

function formatStudentName(user) {
  const explicitName = String(user?.name || '').trim();
  if (explicitName) return explicitName;

  const emailHandle = String(user?.email || '').split('@')[0];
  return emailHandle
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ') || 'Student';
}

function getAvatarGradient(seed) {
  const hash = String(seed || '')
    .split('')
    .reduce((total, char) => total + char.charCodeAt(0), 0);
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length];
}

function getDifficultyPriority(problem) {
  const difficulty = String(problem?.difficulty || '').toUpperCase();
  if (difficulty === 'HARD') return 3;
  if (difficulty === 'MEDIUM') return 2;
  if (difficulty === 'EASY') return 1;
  return 0;
}

function getDifficultyWeight(problem) {
  const priority = getDifficultyPriority(problem);
  if (priority === 3) return 50;
  if (priority === 2) return 35;
  if (priority === 1) return 20;
  return 15;
}

function formatPenalty(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '--';

  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`;
  }

  return `${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
}

function calculateTrend(submissions) {
  if (!submissions.length) return 0;
  if (submissions.some((submission) => submission.status === 'ACCEPTED')) return 1;
  if (submissions.some((submission) => submission.status === 'RUNTIME_ERROR')) return -1;
  return 0;
}

function calculateScopeMetrics(submissions, problemsById, options = {}) {
  const allowedProblemIds = Array.isArray(options.problemIds) ? new Set(options.problemIds) : null;
  const filtered = (submissions || [])
    .filter((submission) => !allowedProblemIds || allowedProblemIds.has(submission.problemId))
    .sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime());

  const grouped = new Map();
  let highestLevel = 0;
  let lastActivityAt = 0;

  filtered.forEach((submission) => {
    const bucket = grouped.get(submission.problemId) || [];
    bucket.push(submission);
    grouped.set(submission.problemId, bucket);

    const problem = submission.problem || problemsById.get(submission.problemId);
    highestLevel = Math.max(highestLevel, getDifficultyPriority(problem));
    lastActivityAt = Math.max(lastActivityAt, new Date(submission.createdAt).getTime());
  });

  const defaultStart = filtered[0] ? new Date(filtered[0].createdAt).getTime() : 0;
  const referenceStart = options.assignmentStartAt
    ? new Date(options.assignmentStartAt).getTime()
    : defaultStart;

  let solved = 0;
  let acceptedWeight = 0;
  let penaltyMs = 0;

  grouped.forEach((entries, problemId) => {
    const accepted = entries.find((submission) => submission.status === 'ACCEPTED');
    if (!accepted) return;

    solved += 1;
    acceptedWeight += getDifficultyWeight(accepted.problem || problemsById.get(problemId));

    const acceptedAt = new Date(accepted.createdAt).getTime();
    const wrongBeforeAccepted = entries.filter((submission) => (
      new Date(submission.createdAt).getTime() < acceptedAt
      && submission.status !== 'ACCEPTED'
    )).length;

    // In a test, time counts from the test start (contest style). In practice (overall), each
    // problem counts only from the student's first try on it: measuring every problem from their
    // first-ever submission added up weeks of calendar time ("1129h").
    const problemStart = options.assignmentStartAt
      ? referenceStart
      : new Date(entries[0].createdAt).getTime();
    penaltyMs += Math.max(0, acceptedAt - (problemStart || acceptedAt));
    penaltyMs += wrongBeforeAccepted * 5 * 60 * 1000;
  });

  const totalPossibleWeight = allowedProblemIds
    ? [...allowedProblemIds].reduce(
      (total, problemId) => total + getDifficultyWeight(problemsById.get(problemId)),
      0,
    )
    : 0;
  const submissionLevel = LEVEL_LABELS[highestLevel] || LEVEL_LABELS[0];

  return {
    submissionCount: filtered.length,
    uniqueProblems: grouped.size,
    solved,
    acceptedWeight,
    penaltyMs: solved > 0 ? penaltyMs : Number.MAX_SAFE_INTEGER,
    timePenalty: solved > 0 ? formatPenalty(penaltyMs) : '--',
    submissionLevel,
    submissionLevelPriority: highestLevel,
    totalPossibleWeight,
    lastActivityAt,
    trend: calculateTrend(filtered),
  };
}

function buildScoreCard(student, submissions, problemsById, activeAssignment, assessmentSub = null, testAttempt = null) {
  const overallMetrics = calculateScopeMetrics(submissions, problemsById);
  const contestMetrics = activeAssignment?.problemIds?.length
    ? calculateScopeMetrics(submissions, problemsById, {
      problemIds: activeAssignment.problemIds,
      assignmentStartAt: activeAssignment.startsAt || null,
    })
    : overallMetrics;

  const maxScore = assessmentSub?.maxScore || testAttempt?.maxScore || (activeAssignment?.problemIds?.length ? activeAssignment.problemIds.length * 10 : 10);
  const contestScore = assessmentSub ? Number(assessmentSub.totalScore || 0) : (testAttempt ? Number(testAttempt.score || 0) : contestMetrics.acceptedWeight);
  const percentage = assessmentSub ? Number(assessmentSub.percentage || 0) : (testAttempt ? Number(testAttempt.percentage || 0) : 0);
  const contestSolved = assessmentSub?.details?.questions
    ? assessmentSub.details.questions.filter((q) => q.status === 'ACCEPTED' || q.status === 'Correct' || q.status === 'Passed' || (q.earnedMarks && q.earnedMarks > 0)).length
    : contestMetrics.solved;

  const startRef = testAttempt?.startsAt || activeAssignment?.startsAt || activeAssignment?.createdAt;
  const endRef = assessmentSub?.createdAt || testAttempt?.submittedAt || testAttempt?.finishedAt;
  const contestPenaltyMs = (startRef && endRef)
    ? Math.max(0, new Date(endRef).getTime() - new Date(startRef).getTime())
    : contestMetrics.penaltyMs;

  const contestTimePenalty = (startRef && endRef)
    ? formatPenalty(contestPenaltyMs)
    : contestMetrics.timePenalty;

  const contestLastActivityAt = assessmentSub ? new Date(assessmentSub.createdAt).getTime() : (testAttempt ? new Date(testAttempt.submittedAt || testAttempt.startedAt).getTime() : contestMetrics.lastActivityAt);

  const overallScore = overallMetrics.acceptedWeight;
  const globalScore = overallMetrics.acceptedWeight;
  const earnedBadge = resolveBadgeForSolvedCount(overallMetrics.solved);

  return {
    userId: student.id,
    username: formatStudentName(student),
    email: student.email,
    usn: student.usn || '',
    department: student.department || '',
    badgeTier: earnedBadge?.tier || student.badgeTier || null,
    badgeLabel: earnedBadge?.label || getBadgePresentation(student).badgeLabel,
    solvedProblemCount: overallMetrics.solved,
    rating: overallScore,
    avatarGradient: getAvatarGradient(student.email || student.id),
    contest: {
      rank: 0,
      score: contestScore,
      maxScore,
      percentage,
      problemsSolved: contestSolved,
      timePenalty: contestTimePenalty,
      trend: contestMetrics.trend,
      timePenaltyMs: contestPenaltyMs,
      submissionLevel: contestMetrics.submissionLevel,
      submissionLevelPriority: contestMetrics.submissionLevelPriority,
      lastActivityAt: contestLastActivityAt,
      submittedAt: assessmentSub ? assessmentSub.createdAt : (testAttempt ? testAttempt.submittedAt : null),
    },
    overall: {
      rank: 0,
      score: overallScore,
      problemsSolved: overallMetrics.solved,
      timePenalty: overallMetrics.timePenalty,
      trend: overallMetrics.trend,
      timePenaltyMs: overallMetrics.penaltyMs,
      submissionLevel: overallMetrics.submissionLevel,
      submissionLevelPriority: overallMetrics.submissionLevelPriority,
      lastActivityAt: overallMetrics.lastActivityAt,
    },
    global: {
      rank: 0,
      score: globalScore,
      problemsSolved: overallMetrics.solved,
      timePenalty: overallMetrics.timePenalty,
      trend: overallMetrics.trend,
      timePenaltyMs: overallMetrics.penaltyMs,
      submissionLevel: overallMetrics.submissionLevel,
      submissionLevelPriority: overallMetrics.submissionLevelPriority,
      lastActivityAt: overallMetrics.lastActivityAt,
    },
  };
}

function compareEntries(scope) {
  return (left, right) => {
    const leftStats = left[scope];
    const rightStats = right[scope];

    if (rightStats.score !== leftStats.score) {
      return rightStats.score - leftStats.score;
    }

    if (rightStats.problemsSolved !== leftStats.problemsSolved) {
      return rightStats.problemsSolved - leftStats.problemsSolved;
    }

    if (leftStats.timePenaltyMs !== rightStats.timePenaltyMs) {
      return leftStats.timePenaltyMs - rightStats.timePenaltyMs;
    }

    if (rightStats.submissionLevelPriority !== leftStats.submissionLevelPriority) {
      return rightStats.submissionLevelPriority - leftStats.submissionLevelPriority;
    }

    if (rightStats.lastActivityAt !== leftStats.lastActivityAt) {
      return rightStats.lastActivityAt - leftStats.lastActivityAt;
    }

    return String(left.username || '').localeCompare(String(right.username || ''));
  };
}

function applyRanks(entries, scope) {
  const rankedIds = new Map();
  [...entries]
    .sort(compareEntries(scope))
    .forEach((entry, index) => {
      rankedIds.set(entry.userId, index + 1);
    });

  return entries.map((entry) => ({
    ...entry,
    [scope]: {
      ...entry[scope],
      rank: rankedIds.get(entry.userId) || 0,
    },
  }));
}

const problemCache = new Map();

function clearProblemCache(id) {
  if (id) {
    problemCache.delete(String(id));
  } else {
    problemCache.clear();
  }
}

async function resolveProblem(problemId) {
  const cacheKey = String(problemId || '');
  if (problemCache.has(cacheKey)) {
    const cached = problemCache.get(cacheKey);
    if (Date.now() - cached.timestamp < 60000) {
      return cached.problem;
    }
  }

  const direct = await prisma.problem.findUnique({ where: { id: cacheKey } });
  if (direct) {
    problemCache.set(cacheKey, { problem: direct, timestamp: Date.now() });
    return direct;
  }

  const legacyId = Number(problemId);
  if (Number.isInteger(legacyId)) {
    const legacy = await prisma.problem.findFirst({ where: { legacyId } });
    if (legacy) {
      problemCache.set(cacheKey, { problem: legacy, timestamp: Date.now() });
      problemCache.set(String(legacy.id), { problem: legacy, timestamp: Date.now() });
    }
    return legacy;
  }

  return null;
}

exports.clearProblemCache = clearProblemCache;

exports.runSample = async (req, res) => {
  const startMs = performance.now();
  try {
    const { problemId, language, code, customInput } = req.body;
    if (!problemId || !language || !code) {
      return res.status(400).json({ error: 'problemId, language, and code are required' });
    }

    const t0 = performance.now();
    const problem = await resolveProblem(problemId);
    const problemQueryMs = Math.round(performance.now() - t0);
    if (!problem) {
      return res.status(404).json({ error: 'problem not found' });
    }

    const t1 = performance.now();
    const execution = await executeSubmission(
      {
        language,
        sourceCode: code,
        fnName: problem.fnName,
        testCases: Array.isArray(problem.testCases) ? problem.testCases : [],
        input: customInput || '',
      },
      { priority: 10 },
    );
    const executionMs = Math.round(performance.now() - t1);

    const t2 = performance.now();
    const tests = Array.isArray(execution.tests) ? execution.tests : [];
    const storedStatus = resolveSubmissionStatus(tests);
    const submission = await prisma.submission.create({
      data: {
        userId: req.user.id,
        problemId: problem.id,
        language,
        code,
        status: storedStatus,
        results: tests,
        timeMs: parseRuntimeMs(execution.runtime),
      },
    });

    const userWithBadge = await syncUserBadge(req.user.id);
    const dbSaveMs = Math.round(performance.now() - t2);
    const totalMs = Math.round(performance.now() - startMs);

    return res.json({
      submissionId: submission.id,
      submission,
      badge: getBadgePresentation(userWithBadge || req.user),
      passed: Boolean(execution.passed),
      status: execution.status || (storedStatus === 'ACCEPTED' ? 'passed' : 'failed'),
      tests,
      runtime: execution.runtime || 'N/A',
      memory: execution.memory || 'N/A',
      beats: execution.beats || 'N/A',
      timings: {
        problemQueryMs,
        executionMs,
        dbSaveMs,
        totalMs,
      },
    });
  } catch (error) {
    return res.status(error.statusCode || 502).json({
      error: error.message || 'Execution failed.',
    });
  }
};

exports.submit = async (req, res) => {
  const startMs = performance.now();
  try {
    const { problemId, language, code } = req.body;
    if (!problemId || !language || !code) {
      return res.status(400).json({ error: 'problemId, language, and code are required' });
    }

    const t0 = performance.now();
    const problem = await resolveProblem(problemId);
    const problemQueryMs = Math.round(performance.now() - t0);
    if (!problem) {
      return res.status(404).json({ error: 'problem not found' });
    }

    const t1 = performance.now();
    const execution = await executeSubmission(
      {
        language,
        sourceCode: code,
        fnName: problem.fnName,
        testCases: Array.isArray(problem.testCases) ? problem.testCases : [],
      },
      { priority: 1 },
    );
    const executionMs = Math.round(performance.now() - t1);

    const t2 = performance.now();
    const tests = Array.isArray(execution.tests) ? execution.tests : [];
    const storedStatus = resolveSubmissionStatus(tests);
    const submission = await prisma.submission.create({
      data: {
        userId: req.user.id,
        problemId: problem.id,
        language,
        code,
        status: storedStatus,
        results: tests,
        timeMs: parseRuntimeMs(execution.runtime),
      },
    });

    const userWithBadge = await syncUserBadge(req.user.id);
    const dbSaveMs = Math.round(performance.now() - t2);
    const totalMs = Math.round(performance.now() - startMs);

    return res.json({
      submission,
      badge: getBadgePresentation(userWithBadge || req.user),
      passed: Boolean(execution.passed),
      status: execution.status || (storedStatus === 'ACCEPTED' ? 'passed' : 'failed'),
      tests,
      runtime: execution.runtime || 'N/A',
      memory: execution.memory || 'N/A',
      beats: execution.beats || 'N/A',
      timings: {
        problemQueryMs,
        executionMs,
        dbSaveMs,
        totalMs,
      },
    });
  } catch (error) {
    return res.status(error.statusCode || 502).json({
      error: error.message || 'Unable to save submission right now.',
    });
  }
};

// Checking a web project starts a small sandboxed process, so each student may run one
// check at a time and a limited number per minute.
const WEB_CHECKS_PER_MINUTE = 12;
const webCheckUsage = new Map();

function takeWebCheckSlot(userId) {
  const now = Date.now();
  const usage = webCheckUsage.get(userId) || { busy: false, times: [] };
  usage.times = usage.times.filter((at) => now - at < 60000);
  if (usage.busy) return { error: 'Your previous check is still running. Wait for it to finish.' };
  if (usage.times.length >= WEB_CHECKS_PER_MINUTE) return { error: 'Too many checks in a minute. Wait a little and try again.' };
  usage.busy = true;
  usage.times.push(now);
  webCheckUsage.set(userId, usage);
  return { release: () => { usage.busy = false; } };
}

// POST /api/submissions/web — runs a web-project question's checks on the student's files.
// With submit: true the answer is saved (it is what the test result uses).
exports.webCheck = async (req, res) => {
  const slot = takeWebCheckSlot(String(req.user.id));
  if (slot.error) return res.status(429).json({ error: slot.error });
  try {
    const problem = await resolveProblem(req.body?.problemId);
    if (!problem || problem.type !== 'web') return res.status(404).json({ error: 'web project question not found' });
    const files = normalizeWebFiles(req.body?.files);
    if (!files.length) return res.status(400).json({ error: 'your project has no files' });

    const graded = await gradeWebProject(files, problem.webChecks || []);
    const tests = graded.results.map((item) => ({ ...item, input: item.label, expected: 'pass', actual: item.status }));
    let submission = null;
    if (req.body?.submit) {
      submission = await prisma.submission.create({
        data: {
          userId: req.user.id,
          problemId: problem.id,
          language: 'web',
          code: JSON.stringify(files),
          status: graded.status === 'ACCEPTED' ? 'ACCEPTED' : 'WRONG_ANSWER',
          results: tests,
        },
      });
      await syncUserBadge(req.user.id);
    }

    return res.json({
      submitted: Boolean(submission),
      submissionId: submission?.id || null,
      status: graded.status,
      passed: graded.status === 'ACCEPTED',
      earnedPoints: graded.earnedPoints,
      totalPoints: graded.totalPoints,
      results: graded.results,
      logs: graded.logs,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Could not check your project right now. Try again.' });
  } finally {
    slot.release();
  }
};

// GET /api/submissions/streak: the signed-in student's daily practice streak and activity calendar.
exports.streak = async (req, res) => {
  try {
    const submissions = await prisma.submission.findMany({
      where: { userId: req.user.id },
      select: { id: true, createdAt: true },
    });
    const { counts, ...streak } = computeStreak(submissions.map((submission) => submission.createdAt));
    return res.json({ ...streak, calendar: calendarFromCounts(counts, streak.today) });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Unable to load your streak right now.' });
  }
};

exports.listByUser = async (req, res) => {
  const { userId } = req.params;
  if (req.user.id !== userId && req.user.role !== 'ADMIN') {
    return res.status(403).json({ error: 'forbidden' });
  }
  if (req.user.id !== userId) {
    const student = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, collegeId: true } });
    if (!student || !canAccessCollege(req.user, student.collegeId)) return res.status(404).json({ error: 'not found' });
  }

  const list = await prisma.submission.findMany({
    where: { userId },
    include: { problem: true },
    orderBy: { createdAt: 'desc' },
  });
  res.json({ submissions: list });
};

// The leaderboard is identical for every student and every student's browser polls it, so one
// build is shared for a few seconds (and concurrent requests wait on the same build) instead of
// reloading every user, submission and result from MongoDB per request.
const LEADERBOARD_CACHE_MS = Number(process.env.LEADERBOARD_CACHE_MS || 15000);
// One cache entry per college ('all' = every college, for the main admin).
const leaderboardCaches = new Map();

const LEADERBOARD_FIELDS = {
  user: {
    id: true, name: true, email: true, usn: true, department: true, role: true,
    badgeTier: true, badgeIds: true, solvedProblemCount: true, lastLoginAt: true, createdAt: true,
  },
  submission: { id: true, userId: true, problemId: true, status: true, createdAt: true, problem: true },
  assessmentSubmission: {
    id: true, userId: true, assignmentId: true, createdAt: true, totalScore: true, maxScore: true, percentage: true,
    'details.questions.status': true, 'details.questions.earnedMarks': true,
  },
  testAttempt: {
    id: true, userId: true, assignmentId: true, status: true, createdAt: true, startedAt: true, startsAt: true,
    submittedAt: true, finishedAt: true, score: true, maxScore: true, percentage: true,
  },
};

// Students rank within their own college; admins see the college(s) they manage.
exports.leaderboard = async (req, res) => {
  try {
    const collegeId = req.user.role === 'ADMIN' ? scopeCollegeId(req) : collegeKey(req.user.collegeId);
    const key = collegeId || 'all';
    const cache = leaderboardCaches.get(key) || { payload: null, builtAt: 0, pending: null };
    leaderboardCaches.set(key, cache);
    if (cache.payload && Date.now() - cache.builtAt < LEADERBOARD_CACHE_MS) {
      return res.json(cache.payload);
    }

    if (!cache.pending) {
      cache.pending = buildLeaderboard(collegeId)
        .then((payload) => {
          Object.assign(cache, { payload, builtAt: Date.now(), pending: null });
          return payload;
        })
        .catch((error) => {
          cache.pending = null;
          throw error;
        });
    }

    return res.json(await cache.pending);
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'server error' });
  }
};

async function buildLeaderboard(collegeId = null) {
    // `collegeId` is a college id, "general", or null for everyone.
    const inGroup = (value) => collegeId === null || collegeKey(value) === collegeId;
    const activeAssignment = (await prisma.testAssignment.findMany({
      where: { status: 'LIVE' },
      orderBy: { startsAt: 'desc' },
    })).find((assignment) => inGroup(assignment.collegeId)) || null;

    // Only the fields the leaderboard uses are read (not code, test results or exam answers).
    const students = (await prisma.user.findMany({
      where: {
        role: { in: ['USER', 'STUDENT', 'user', 'student'] },
      },
      orderBy: [{ lastLoginAt: 'desc' }, { createdAt: 'desc' }],
      select: { ...LEADERBOARD_FIELDS.user, collegeId: true },
    })).filter((student) => inGroup(student.collegeId));

    if (!students.length) {
      return {
        leaderboard: [],
        contestLeaderboard: [],
        activeAssignmentId: activeAssignment?.id || null,
        activeAssignmentTitle: activeAssignment?.title || null,
        submittedCount: 0,
        totalRegisteredCount: 0,
      };
    }

    const [submissions, assessmentSubmissions, testAttempts] = await Promise.all([
      prisma.submission.findMany({
        where: { userId: { in: students.map((student) => student.id) } },
        include: { problem: true },
        orderBy: { createdAt: 'asc' },
        select: LEADERBOARD_FIELDS.submission,
      }),
      prisma.assessmentSubmission.findMany({
        orderBy: { createdAt: 'desc' },
        select: LEADERBOARD_FIELDS.assessmentSubmission,
      }),
      prisma.testAttempt.findMany({
        where: { status: { in: ['SUBMITTED', 'AUTO_SUBMITTED'] } },
        orderBy: { createdAt: 'desc' },
        select: LEADERBOARD_FIELDS.testAttempt,
      }),
    ]);

    const assessmentSubmissionByUserId = new Map();
    assessmentSubmissions.forEach((sub) => {
      if (!assessmentSubmissionByUserId.has(sub.userId)) {
        if (!activeAssignment || sub.assignmentId === activeAssignment.id) {
          assessmentSubmissionByUserId.set(sub.userId, sub);
        }
      }
    });

    const testAttemptByUserId = new Map();
    testAttempts.forEach((att) => {
      if (!testAttemptByUserId.has(att.userId)) {
        if (!activeAssignment || att.assignmentId === activeAssignment.id) {
          testAttemptByUserId.set(att.userId, att);
        }
      }
    });

    const completedUserIdsForContest = new Set([
      ...assessmentSubmissionByUserId.keys(),
      ...testAttemptByUserId.keys(),
    ]);

    const problemsById = new Map();
    submissions.forEach((submission) => {
      if (submission.problem) {
        problemsById.set(submission.problemId, submission.problem);
      }
    });

    if (activeAssignment?.problemIds?.length) {
      const contestProblems = await prisma.problem.findMany({
        where: { id: { in: activeAssignment.problemIds } },
        select: { id: true, difficulty: true },
      });
      contestProblems.forEach((problem) => {
        problemsById.set(problem.id, problem);
      });
    }

    const groupedSubmissions = new Map();
    submissions.forEach((submission) => {
      const bucket = groupedSubmissions.get(submission.userId) || [];
      bucket.push(submission);
      groupedSubmissions.set(submission.userId, bucket);
    });

    let leaderboard = students
      .map((student) => {
        const assessmentSub = assessmentSubmissionByUserId.get(student.id) || null;
        const testAttempt = testAttemptByUserId.get(student.id) || null;
        const studentSubmissions = groupedSubmissions.get(student.id) || [];
        const card = buildScoreCard(student, studentSubmissions, problemsById, activeAssignment, assessmentSub, testAttempt);
        const hasContestSubmission = completedUserIdsForContest.has(student.id);
        const attemptStatus = testAttempt?.status || (assessmentSub ? 'SUBMITTED' : 'NOT_STARTED');
        const { currentStreak, longestStreak } = computeStreak(studentSubmissions.map((submission) => submission.createdAt));
        return {
          ...card,
          hasContestSubmission,
          attemptStatus,
          streak: { current: currentStreak, longest: longestStreak },
        };
      });

    // Only students who have submitted the contest appear in contest rankings
    const contestEligible = leaderboard.filter((entry) => entry.hasContestSubmission);
    const contestRanked = applyRanks(contestEligible, 'contest');
    const contestRankMap = new Map(contestRanked.map((item) => [item.userId, item.contest.rank]));

    leaderboard = leaderboard.map((entry) => ({
      ...entry,
      contest: {
        ...entry.contest,
        rank: contestRankMap.get(entry.userId) || 0,
      },
    }));

    leaderboard = applyRanks(leaderboard, 'overall');
    leaderboard = applyRanks(leaderboard, 'global');

    return {
      leaderboard,
      contestLeaderboard: contestRanked,
      activeAssignmentId: activeAssignment?.id || null,
      activeAssignmentTitle: activeAssignment?.title || null,
      submittedCount: contestRanked.length,
      totalRegisteredCount: students.length,
    };
}

// ── Data analytics answers (SQL / Excel workbook / dashboard) ────────────────
const { isDataType } = require('../lib/problemHelpers');
const { gradeSqlAnswer, tools: dataTools } = require('../lib/sqlGrader');
const MAX_DATA_ANSWER_CHARS = 1500000;

function normalizeDataAnswer(type, answer) {
  if (type === 'sql') return { query: String(answer?.query || '').slice(0, 20000) };
  if (type === 'excel') return { workbook: dataTools.normalizeWorkbook(answer?.workbook) };
  return { dashboard: dataTools.normalizeDashboard(answer?.dashboard) };
}
exports.normalizeDataAnswer = normalizeDataAnswer;

function dataAnswerIsEmpty(type, answer) {
  if (type === 'sql') return !answer.query.trim();
  if (type === 'excel') return !answer.workbook.sheets.some((sheet) => Object.keys(sheet.cells).length);
  return !answer.dashboard.charts.length && !answer.dashboard.insights.trim();
}

// POST /api/submissions/data — { problemId, answer, submit, testId? }
// True when the question is in a test that is running now for this student. Its expected result is
// then never shown, even when the answer is checked outside the test screen.
async function inLiveTestFor(user, problemId) {
  const live = await prisma.testAssignment.findMany({ where: { status: 'LIVE' } });
  return live.some((assignment) => (assignment.problemIds || []).map(String).includes(String(problemId))
    && canAccessCollege(user, assignment.collegeId));
}

// SQL answers are checked right away against the question's correct query. Excel and dashboard
// answers can only be submitted; an admin marks them.
exports.dataAnswer = async (req, res) => {
  try {
    const problem = await resolveProblem(req.body?.problemId);
    if (!problem || !isDataType(problem.type)) return res.status(404).json({ error: 'data question not found' });
    const type = problem.type;
    const submit = Boolean(req.body?.submit);
    const testId = req.body?.testId ? String(req.body.testId) : null;
    const answer = normalizeDataAnswer(type, req.body?.answer);
    const code = type === 'sql' ? answer.query : JSON.stringify(type === 'excel' ? answer.workbook : answer.dashboard);
    if (code.length > MAX_DATA_ANSWER_CHARS) return res.status(413).json({ error: 'Your answer is too large to save.' });

    if (type === 'sql') {
      const slot = takeWebCheckSlot(String(req.user.id));
      if (slot.error) return res.status(429).json({ error: slot.error });
      try {
        const graded = await gradeSqlAnswer(problem, answer.query);
        let submission = null;
        if (submit) {
          submission = await prisma.submission.create({
            data: {
              userId: req.user.id,
              problemId: problem.id,
              language: 'sql',
              code,
              status: graded.status,
              results: [{ label: 'Result matches the expected result', status: graded.passed ? 'pass' : 'fail', message: graded.message }],
              ...(testId ? { assignmentId: testId } : {}),
            },
          });
          await syncUserBadge(req.user.id);
        }
        return res.json({
          submitted: Boolean(submission),
          submissionId: submission?.id || null,
          status: graded.status,
          passed: graded.passed,
          message: graded.message,
          result: graded.result,
          // During a test the expected output is not shown.
          expected: testId || await inLiveTestFor(req.user, problem.id) ? null : graded.expected,
        });
      } finally {
        slot.release();
      }
    }

    if (!submit) return res.status(400).json({ error: 'This answer is marked by your teacher. Use Submit to send it.' });
    if (dataAnswerIsEmpty(type, answer)) return res.status(400).json({ error: 'Your answer is empty.' });
    const submission = await prisma.submission.create({
      data: {
        userId: req.user.id,
        problemId: problem.id,
        language: type,
        code,
        status: 'PENDING_REVIEW',
        results: [],
        review: null,
        ...(testId ? { assignmentId: testId } : {}),
      },
    });
    return res.json({ submitted: true, submissionId: submission.id, status: 'PENDING_REVIEW' });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Could not save your answer right now. Try again.' });
  }
};

// GET /api/submissions/data/:problemId — the student's latest practice answer and its review.
exports.latestDataAnswer = async (req, res) => {
  try {
    const problem = await resolveProblem(req.params.problemId);
    if (!problem) return res.status(404).json({ error: 'not found' });
    const list = await prisma.submission.findMany({
      where: { userId: req.user.id, problemId: problem.id },
      orderBy: { createdAt: 'desc' },
    });
    const latest = list.find((item) => !item.assignmentId && item.language === problem.type) || null;
    if (!latest) return res.json({ submission: null });
    return res.json({
      submission: {
        id: latest.id,
        status: latest.status,
        createdAt: latest.createdAt,
        review: latest.review || null,
        code: latest.code,
      },
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Could not load your answer.' });
  }
};
