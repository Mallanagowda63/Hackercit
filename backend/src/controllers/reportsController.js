const prisma = require('../prismaClient');
const { toClientDifficulty } = require('../lib/problemHelpers');
const { canAccessCollege, filterByScope } = require('../lib/collegeScope');

function formatStudentName(user) {
  if (!user) return 'Unknown Student';
  const explicitName = String(user.name || '').trim();
  if (explicitName) return explicitName;

  const emailHandle = String(user.email || '').split('@')[0];
  const formattedHandle = emailHandle
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

  return formattedHandle || 'Unknown Student';
}

function formatStudentUsn(user) {
  if (!user || !user.usn || String(user.usn).trim() === '' || String(user.usn).trim() === '--') {
    return 'Not Available';
  }
  return String(user.usn).trim();
}

function formatStudentEmail(user) {
  if (!user || !user.email || String(user.email).trim() === '') {
    return 'Not Available';
  }
  return String(user.email).trim();
}

function formatStudentDept(user) {
  if (!user || !user.department || String(user.department).trim() === '' || String(user.department).trim() === '--') {
    return 'Not Available';
  }
  return String(user.department).trim();
}

function calculateTimeUsedMinutes(createdAt, assignmentStartAt, durationMinutes) {
  if (!createdAt) return 0;
  const start = assignmentStartAt ? new Date(assignmentStartAt).getTime() : new Date(createdAt).getTime() - 60000;
  const diffMs = Math.max(0, new Date(createdAt).getTime() - start);
  const minutes = Math.round(diffMs / (1000 * 60));
  return Math.min(minutes, durationMinutes || 120);
}

// GET /api/admin/reports/tests
exports.listReportsOverview = async (req, res) => {
  try {
    const assignments = filterByScope(req, await prisma.testAssignment.findMany({
      orderBy: { createdAt: 'desc' },
    }));

    // Only the score fields this overview shows (not every answer and line of code).
    const submissions = await prisma.assessmentSubmission.findMany({
      orderBy: { createdAt: 'desc' },
      select: { id: true, assignmentId: true, userId: true, percentage: true, totalScore: true, maxScore: true, createdAt: true },
    });

    const submissionsByAssignment = new Map();
    submissions.forEach((sub) => {
      const list = submissionsByAssignment.get(sub.assignmentId) || [];
      list.push(sub);
      submissionsByAssignment.set(sub.assignmentId, list);
    });

    const reportsOverview = assignments.map((assignment) => {
      const subs = submissionsByAssignment.get(assignment.id) || [];
      const completedSubs = subs.filter((s) => s.percentage !== undefined && s.percentage !== null);
      
      const totalStudents = subs.length;
      const completedCount = completedSubs.length;

      let avgPercentage = 0;
      let topScore = 0;
      let maxScore = 0;

      if (completedSubs.length) {
        const sumPercentage = completedSubs.reduce((sum, s) => sum + (s.percentage || 0), 0);
        avgPercentage = Math.round((sumPercentage / completedSubs.length) * 10) / 10;
        topScore = Math.max(...completedSubs.map((s) => s.totalScore || 0));
        maxScore = completedSubs[0]?.maxScore || 0;
      }

      return {
        id: assignment.id,
        title: assignment.title,
        difficulty: assignment.difficulty ? toClientDifficulty(assignment.difficulty) : 'Medium',
        durationMinutes: assignment.durationMinutes,
        status: assignment.status,
        createdAt: assignment.createdAt,
        totalStudents,
        completedCount,
        avgPercentage,
        topScore,
        maxScore,
      };
    });

    return res.json({ reports: reportsOverview });
  } catch (error) {
    console.error('Error in listReportsOverview:', error);
    return res.status(500).json({ error: 'Failed to fetch reports overview.' });
  }
};

// GET /api/admin/reports/tests/:testId
exports.getTestReport = async (req, res) => {
  try {
    const { testId } = req.params;

    const assignment = await prisma.testAssignment.findUnique({
      where: { id: testId },
    });

    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) {
      return res.status(404).json({ error: 'Assessment not found.' });
    }

    const submissions = await prisma.assessmentSubmission.findMany({
      where: { assignmentId: testId },
      include: {
        user: {
          select: { id: true, name: true, email: true, usn: true, department: true, phone: true },
        },
      },
      orderBy: [
        { totalScore: 'desc' },
        { createdAt: 'asc' },
      ],
      // Scores only: the answers and code are loaded when one student's report is opened.
      select: {
        id: true, userId: true, assignmentId: true, createdAt: true, totalScore: true, maxScore: true,
        percentage: true, theoryScore: true, codingScore: true,
        'details.maxTheoryScore': true, 'details.maxCodingScore': true, 'details.questions.needsReview': true,
      },
    });

    // Explicit Batch User Resolution to resolve raw DB user documents
    const missingUserIds = [...new Set(submissions.filter((s) => !s.user && s.userId).map((s) => s.userId))];
    let resolvedUserMap = new Map();
    if (missingUserIds.length) {
      const fetchedUsers = await prisma.user.findMany({
        where: { id: { in: missingUserIds } },
        select: { id: true, name: true, email: true, usn: true, department: true, phone: true },
      });
      fetchedUsers.forEach((u) => resolvedUserMap.set(String(u.id), u));
    }

    const uniqueUserSubmissions = [];
    const seenUsers = new Set();
    submissions.forEach((sub) => {
      sub.user = sub.user || resolvedUserMap.get(String(sub.userId)) || null;
      if (!seenUsers.has(sub.userId)) {
        seenUsers.add(sub.userId);
        uniqueUserSubmissions.push(sub);
      }
    });

    // Every student who started the exam, so students whose exam never got submitted (lost submit,
    // malpractice, closed browser) are in the report too, not only the graded ones.
    const attempts = await prisma.testAttempt.findMany({
      where: { assignmentId: testId },
      select: { id: true, userId: true, assignmentId: true, status: true, startedAt: true, finishedAt: true, interruptionCount: true, finishReason: true },
    });
    const latestAttemptByUser = new Map();
    attempts
      .sort((a, b) => new Date(b.startedAt || 0) - new Date(a.startedAt || 0))
      .forEach((attempt) => {
        const key = String(attempt.userId);
        if (!latestAttemptByUser.has(key)) latestAttemptByUser.set(key, attempt);
      });
    const isLive = assignment.status === 'LIVE';

    // SUBMITTED = Final Submit; COMPLETED / AUTO_SUBMITTED = time up, test stopped or server
    // auto-submit; INTERRUPTED = ended for warnings or rejected in the proctoring review.
    const describeResult = (attempt, hasSubmission) => {
      if (attempt?.status === 'INTERRUPTED') return hasSubmission ? 'Malpractice (submitted)' : 'Malpractice (not submitted)';
      if (hasSubmission) return !attempt || attempt.status === 'SUBMITTED' ? 'Submitted' : 'Auto-submitted';
      if (attempt?.status === 'IN_PROGRESS' && isLive) return 'In progress';
      return 'Not submitted';
    };
    const attemptDetails = (attempt) => ({
      warnings: Number(attempt?.interruptionCount || 0),
      finishReason: attempt?.finishReason || '',
      startedAt: attempt?.startedAt || null,
    });

    // Rank calculation (Score desc, then submission time asc)
    const rankedSubmissions = uniqueUserSubmissions.map((sub, idx) => {
      const attempt = latestAttemptByUser.get(String(sub.userId)) || null;
      const u = sub.user;
      const studentName = formatStudentName(u);
      const studentUsn = formatStudentUsn(u);
      const studentEmail = formatStudentEmail(u);
      const studentDepartment = formatStudentDept(u);
      const timeUsed = calculateTimeUsedMinutes(sub.createdAt, assignment.startsAt || assignment.createdAt, assignment.durationMinutes);

      return {
        rank: idx + 1,
        submissionId: sub.id,
        userId: sub.userId,
        student: {
          id: u?.id || sub.userId,
          name: studentName,
          usn: studentUsn,
          email: studentEmail,
          department: studentDepartment,
        },
        studentName,
        studentEmail,
        studentUsn,
        studentDepartment,
        studentPhone: u?.phone || '',
        totalScore: sub.totalScore,
        maxScore: sub.maxScore,
        percentage: sub.percentage,
        theoryScore: sub.theoryScore,
        codingScore: sub.codingScore,
        // Excel / dashboard answers still waiting for an admin's marks.
        pendingReview: (Array.isArray(sub.details?.questions) ? sub.details.questions : []).filter((q) => q && q.needsReview).length,
        status: sub.percentage !== undefined ? 'Completed' : 'In Progress',
        result: describeResult(attempt, true),
        ...attemptDetails(attempt),
        submittedAt: sub.createdAt,
        timeUsedMinutes: timeUsed,
      };
    });

    const unsubmittedAttempts = [...latestAttemptByUser.values()].filter((attempt) => !seenUsers.has(attempt.userId) && !seenUsers.has(String(attempt.userId)));
    const unsubmittedUsers = unsubmittedAttempts.length
      ? await prisma.user.findMany({
        where: { id: { in: unsubmittedAttempts.map((attempt) => String(attempt.userId)) } },
        select: { id: true, name: true, email: true, usn: true, department: true, phone: true },
      })
      : [];
    const unsubmittedUserById = new Map(unsubmittedUsers.map((u) => [String(u.id), u]));
    const unsubmittedRows = unsubmittedAttempts.map((attempt) => {
      const u = unsubmittedUserById.get(String(attempt.userId)) || null;
      const studentName = formatStudentName(u);
      const startedMs = new Date(attempt.startedAt || 0).getTime();
      const endMs = attempt.finishedAt ? new Date(attempt.finishedAt).getTime() : Date.now();
      return {
        rank: null,
        submissionId: null,
        userId: attempt.userId,
        student: {
          id: u?.id || attempt.userId,
          name: studentName,
          usn: formatStudentUsn(u),
          email: formatStudentEmail(u),
          department: formatStudentDept(u),
        },
        studentName,
        studentEmail: formatStudentEmail(u),
        studentUsn: formatStudentUsn(u),
        studentDepartment: formatStudentDept(u),
        studentPhone: u?.phone || '',
        totalScore: 0,
        maxScore: rankedSubmissions[0]?.maxScore || 0,
        percentage: 0,
        theoryScore: 0,
        codingScore: 0,
        status: 'Not Submitted',
        result: describeResult(attempt, false),
        ...attemptDetails(attempt),
        submittedAt: null,
        timeUsedMinutes: Number.isFinite(startedMs) && startedMs > 0
          ? Math.min(Math.round(Math.max(0, endMs - startedMs) / 60000), assignment.durationMinutes || 120)
          : 0,
      };
    });
    const allStudentRows = [...rankedSubmissions, ...unsubmittedRows];
    const countResult = (prefix) => allStudentRows.filter((row) => row.result.startsWith(prefix)).length;
    const resultCounts = {
      tookExam: allStudentRows.length,
      submitted: countResult('Submitted'),
      autoSubmitted: countResult('Auto-submitted'),
      malpractice: countResult('Malpractice'),
      notSubmitted: countResult('Not submitted'),
      inProgress: countResult('In progress'),
    };

    const top3 = rankedSubmissions.slice(0, 3).map((student) => ({
      ...student,
      medal: student.rank === 1 ? '🥇' : student.rank === 2 ? '🥈' : '🥉',
    }));

    // Scores/averages below are over graded exams only; the student counts include everyone who started.
    const gradedCount = rankedSubmissions.length;
    const totalStudents = allStudentRows.length;
    const completedStudents = rankedSubmissions.filter((s) => s.status === 'Completed').length;
    const inProgressStudents = totalStudents - completedStudents;

    let avgPercentage = 0;
    let avgScore = 0;
    let highestScore = 0;
    let lowestScore = 0;
    let avgTheoryScore = 0;
    let maxTheoryScore = 0;
    let avgCodingScore = 0;
    let maxCodingScore = 0;

    if (gradedCount > 0) {
      const sumScore = rankedSubmissions.reduce((sum, s) => sum + s.totalScore, 0);
      const sumPercentage = rankedSubmissions.reduce((sum, s) => sum + s.percentage, 0);
      const sumTheory = rankedSubmissions.reduce((sum, s) => sum + s.theoryScore, 0);
      const sumCoding = rankedSubmissions.reduce((sum, s) => sum + s.codingScore, 0);

      avgScore = Math.round((sumScore / gradedCount) * 10) / 10;
      avgPercentage = Math.round((sumPercentage / gradedCount) * 10) / 10;
      avgTheoryScore = Math.round((sumTheory / gradedCount) * 10) / 10;
      avgCodingScore = Math.round((sumCoding / gradedCount) * 10) / 10;

      highestScore = Math.max(...rankedSubmissions.map((s) => s.totalScore));
      lowestScore = Math.min(...rankedSubmissions.map((s) => s.totalScore));
      maxTheoryScore = Math.max(0, ...uniqueUserSubmissions.map((s) => s.details?.maxTheoryScore || 0));
      maxCodingScore = Math.max(0, ...uniqueUserSubmissions.map((s) => s.details?.maxCodingScore || 0));
    }

    return res.json({
      test: {
        id: assignment.id,
        title: assignment.title,
        difficulty: assignment.difficulty ? toClientDifficulty(assignment.difficulty) : 'Medium',
        durationMinutes: assignment.durationMinutes,
        status: assignment.status,
        createdAt: assignment.createdAt,
      },
      stats: {
        totalStudents,
        completedStudents,
        inProgressStudents,
        avgScore,
        highestScore,
        lowestScore,
        avgPercentage,
        avgTheoryScore,
        avgCodingScore,
        maxScore: rankedSubmissions[0]?.maxScore || 0,
        ...resultCounts,
      },
      top3,
      students: allStudentRows,
    });
  } catch (error) {
    console.error('Error in getTestReport:', error);
    return res.status(500).json({ error: 'Failed to fetch test report.' });
  }
};

// GET /api/admin/reports/tests/:testId/students/:studentId
exports.getStudentDetailReport = async (req, res) => {
  try {
    const { testId, studentId } = req.params;

    const assignment = await prisma.testAssignment.findUnique({
      where: { id: testId },
    });

    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) {
      return res.status(404).json({ error: 'Assessment not found.' });
    }

    const user = await prisma.user.findUnique({
      where: { id: studentId },
      select: { id: true, name: true, email: true, usn: true, department: true, phone: true, collegeId: true },
    });

    if (!user || !canAccessCollege(req.user, user.collegeId)) {
      return res.status(404).json({ error: 'Student not found.' });
    }

    const submission = await prisma.assessmentSubmission.findFirst({
      where: {
        assignmentId: testId,
        userId: studentId,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!submission) {
      return res.status(404).json({ error: 'No submission found for this student on this test.' });
    }

    // Get proctoring attempt details for this student & test
    const attempt = await prisma.testAttempt.findFirst({
      where: { assignmentId: testId, userId: studentId },
      orderBy: { startedAt: 'desc' },
    });

    // Get rank among all students for this test
    const allTestSubmissions = await prisma.assessmentSubmission.findMany({
      where: { assignmentId: testId },
      select: { userId: true, totalScore: true, createdAt: true },
      orderBy: [
        { totalScore: 'desc' },
        { createdAt: 'asc' },
      ],
    });

    const uniqueUserSubs = [];
    const seenUsers = new Set();
    allTestSubmissions.forEach((s) => {
      if (!seenUsers.has(s.userId)) {
        seenUsers.add(s.userId);
        uniqueUserSubs.push(s);
      }
    });

    const rankIdx = uniqueUserSubs.findIndex((s) => s.userId === studentId);
    const rank = rankIdx >= 0 ? rankIdx + 1 : uniqueUserSubs.length;

    const studentName = formatStudentName(user);
    const studentUsn = formatStudentUsn(user);
    const studentEmail = formatStudentEmail(user);
    const studentDept = formatStudentDept(user);
    const timeUsedMinutes = calculateTimeUsedMinutes(submission.createdAt, assignment.startsAt || assignment.createdAt, assignment.durationMinutes);

    return res.json({
      student: {
        id: user.id,
        name: studentName,
        email: studentEmail,
        usn: studentUsn,
        department: studentDept,
      },
      test: {
        id: assignment.id,
        title: assignment.title,
        durationMinutes: assignment.durationMinutes,
      },
      submission: {
        id: submission.id,
        rank,
        totalStudents: uniqueUserSubs.length,
        totalScore: submission.totalScore,
        maxScore: submission.maxScore,
        percentage: submission.percentage,
        theoryScore: submission.theoryScore,
        codingScore: submission.codingScore,
        timeUsedMinutes,
        createdAt: submission.createdAt,
        details: submission.details || {},
      },
      proctoring: attempt ? {
        attemptId: attempt.id,
        status: attempt.status,
        finishReason: attempt.finishReason,
        interruptionCount: attempt.interruptionCount || 0,
        interruptions: attempt.interruptions || [],
      } : null,
    });
  } catch (error) {
    console.error('Error in getStudentDetailReport:', error);
    return res.status(500).json({ error: 'Failed to fetch student detail report.' });
  }
};

// POST /api/admin/reports/tests/:testId/students/:studentId/marks — the admin changes the marks
// a student got for one question (for example after looking at a web project). Totals, the
// percentage and the student's attempt are updated to match.
exports.adjustQuestionMarks = async (req, res) => {
  try {
    const { testId, studentId } = req.params;
    const questionId = String(req.body?.questionId || '');
    const assignment = await prisma.testAssignment.findUnique({ where: { id: testId } });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) {
      return res.status(404).json({ error: 'Assessment not found.' });
    }
    const user = await prisma.user.findUnique({ where: { id: studentId }, select: { id: true, collegeId: true } });
    if (!user || !canAccessCollege(req.user, user.collegeId)) {
      return res.status(404).json({ error: 'Student not found.' });
    }
    const submission = await prisma.assessmentSubmission.findFirst({
      where: { assignmentId: testId, userId: studentId },
      orderBy: { createdAt: 'desc' },
    });
    if (!submission) return res.status(404).json({ error: 'No submission found for this student on this test.' });

    const details = submission.details && typeof submission.details === 'object' ? submission.details : {};
    const questions = Array.isArray(details.questions) ? details.questions : [];
    const index = questions.findIndex((question) => String(question.questionId) === questionId);
    if (index < 0) return res.status(404).json({ error: 'That question is not in this submission.' });

    const question = questions[index];
    const maxMarks = Number(question.marks) || 0;
    const marks = Number(req.body?.marks);
    if (!Number.isFinite(marks) || marks < 0 || marks > maxMarks) {
      return res.status(400).json({ error: `Marks must be between 0 and ${maxMarks}.` });
    }

    const updatedQuestion = {
      ...question,
      autoMarks: question.autoMarks ?? question.earnedMarks,
      earnedMarks: Math.round(marks * 100) / 100,
      adjusted: true,
      needsReview: false,
      ...(question.needsReview || question.status === 'Pending review' ? { status: 'Reviewed' } : {}),
      ...(req.body?.feedback !== undefined ? { feedback: String(req.body.feedback || '').trim().slice(0, 4000) } : {}),
      adjustedAt: new Date().toISOString(),
      adjustedBy: req.user.email || String(req.user.id),
    };
    const nextQuestions = questions.map((item, i) => (i === index ? updatedQuestion : item));
    const sum = (items) => Math.round(items.reduce((total, item) => total + (Number(item.earnedMarks) || 0), 0) * 100) / 100;
    const theoryScore = sum(nextQuestions.filter((item) => item.type === 'theory'));
    const codingScore = sum(nextQuestions.filter((item) => item.type !== 'theory'));
    const totalScore = Math.round((theoryScore + codingScore) * 100) / 100;
    const maxScore = Number(submission.maxScore) || 0;
    const percentage = maxScore > 0 ? Math.round((totalScore / maxScore) * 10000) / 100 : 0;

    await prisma.assessmentSubmission.update({
      where: { id: submission.id },
      data: { details: { ...details, questions: nextQuestions }, theoryScore, codingScore, totalScore, percentage },
    });
    const attempt = await prisma.testAttempt.findFirst({
      where: { assignmentId: testId, userId: studentId },
      orderBy: { startedAt: 'desc' },
    });
    if (attempt) {
      await prisma.testAttempt.update({ where: { id: attempt.id }, data: { score: totalScore, percentage } });
    }

    return res.json({ question: updatedQuestion, totalScore, maxScore, percentage, theoryScore, codingScore });
  } catch (error) {
    console.error('Error in adjustQuestionMarks:', error);
    return res.status(500).json({ error: 'Could not change the marks.' });
  }
};

// GET /api/admin/reports/submissions/:submissionId
exports.getCodingSubmissionDetail = async (req, res) => {
  try {
    const { submissionId } = req.params;

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        user: { select: { id: true, name: true, email: true, usn: true, department: true, phone: true, collegeId: true } },
        problem: { select: { id: true, title: true, statement: true, difficulty: true, marks: true } },
      },
    });

    if (!submission) {
      return res.status(404).json({ error: 'Coding submission not found.' });
    }

    if (!submission.user && submission.userId) {
      submission.user = await prisma.user.findUnique({
        where: { id: submission.userId },
        select: { id: true, name: true, email: true, usn: true, department: true, phone: true, collegeId: true },
      });
    }

    if (!canAccessCollege(req.user, submission.user?.collegeId)) {
      return res.status(404).json({ error: 'Coding submission not found.' });
    }

    if (submission.user) {
      submission.user.name = formatStudentName(submission.user);
      submission.user.usn = formatStudentUsn(submission.user);
    }

    return res.json({ submission });
  } catch (error) {
    console.error('Error in getCodingSubmissionDetail:', error);
    return res.status(500).json({ error: 'Failed to fetch submission detail.' });
  }
};

// GET /api/admin/reports/monitor/:testId — Live Monitor: what every student in a test is doing now.
// Built from each attempt's latest check-in (sent by the exam page about every 30s): progress,
// camera flags and a small camera snapshot, plus the warnings recorded on the attempt.
const MONITOR_ONLINE_MS = 90 * 1000;

function describeMonitorEvent(event) {
  const type = event?.eventType || 'WARNING';
  const reason = event?.metadata?.reason || event?.reason || type.replace(/_/g, ' ').toLowerCase();
  return { type, reason: String(reason).slice(0, 160), at: event?.timestamp || event?.at || null };
}

exports.getLiveMonitor = async (req, res) => {
  try {
    const { testId } = req.params;
    const assignment = await prisma.testAssignment.findUnique({
      where: { id: testId },
      select: { id: true, title: true, status: true, startsAt: true, endsAt: true, durationMinutes: true, problemIds: true, collegeId: true },
    });
    if (!assignment || !canAccessCollege(req.user, assignment.collegeId)) return res.status(404).json({ error: 'Assessment not found.' });

    const runStart = assignment.startsAt ? new Date(assignment.startsAt).getTime() : 0;
    const attempts = await prisma.testAttempt.findMany({
      where: { assignmentId: testId },
      orderBy: [{ startedAt: 'desc' }],
      select: {
        id: true, userId: true, status: true, startedAt: true, finishedAt: true, submittedAt: true, finishReason: true,
        interruptionCount: true, interruptions: true, lastSeenAt: true, liveProgress: true, liveSnapshot: true,
        liveSnapshotAt: true, assessmentSubmittedAt: true, submitRequestedAt: true,
      },
    });
    const latestByUser = new Map();
    attempts.forEach((attempt) => {
      if (new Date(attempt.startedAt || 0).getTime() < runStart) return;
      const key = String(attempt.userId);
      if (!latestByUser.has(key)) latestByUser.set(key, attempt);
    });

    const userIds = [...latestByUser.keys()];
    const users = userIds.length
      ? await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true, email: true, usn: true, department: true, phone: true },
      })
      : [];
    const userById = new Map(users.map((u) => [String(u.id), u]));

    const now = Date.now();
    const durationMs = (assignment.durationMinutes || 60) * 60 * 1000;
    const endsAtMs = assignment.endsAt ? new Date(assignment.endsAt).getTime() : NaN;
    const totalQuestions = Array.isArray(assignment.problemIds) ? assignment.problemIds.length : 0;

    const students = [...latestByUser.values()].map((attempt) => {
      const user = userById.get(String(attempt.userId)) || null;
      const lastSeenMs = attempt.lastSeenAt ? new Date(attempt.lastSeenAt).getTime() : NaN;
      const online = Number.isFinite(lastSeenMs) && now - lastSeenMs <= MONITOR_ONLINE_MS;
      const inProgress = attempt.status === 'IN_PROGRESS' && !attempt.assessmentSubmittedAt;

      let state;
      if (attempt.status === 'INTERRUPTED') state = 'Malpractice';
      else if (!inProgress) state = attempt.status === 'SUBMITTED' ? 'Submitted' : 'Auto-submitted';
      else state = online ? 'Writing' : 'Inactive';

      const startedMs = new Date(attempt.startedAt || 0).getTime();
      const deadline = Math.min(startedMs + durationMs, Number.isFinite(endsAtMs) ? endsAtMs : Infinity);
      const events = Array.isArray(attempt.interruptions) ? attempt.interruptions : [];
      const progress = attempt.liveProgress || null;
      // Camera flags only mean "right now" while the student is checking in.
      const live = state === 'Writing' && progress;

      return {
        attemptId: attempt.id,
        userId: attempt.userId,
        name: user?.name || user?.email || 'Unknown student',
        email: user?.email || '',
        usn: user?.usn || '',
        department: user?.department || '',
        phone: user?.phone || '',
        state,
        startedAt: attempt.startedAt,
        lastSeenAt: attempt.lastSeenAt || null,
        timeLeftSeconds: inProgress ? Math.max(0, Math.round((deadline - now) / 1000)) : 0,
        answered: progress?.answered ?? null,
        totalQuestions: progress?.total || totalQuestions,
        currentQuestion: progress?.current || null,
        currentTitle: progress?.currentTitle || '',
        cameraIssue: live ? progress.cameraIssue || '' : '',
        phoneDetected: Boolean(live && progress.phoneDetected),
        faceMissing: Boolean(live && progress.faceMissing),
        warnings: Number(attempt.interruptionCount || events.filter((e) => (e?.score || 0) > 0).length || 0),
        recentEvents: events.slice(-3).reverse().map(describeMonitorEvent),
        finishReason: attempt.finishReason || '',
        // Photos only for students still in the exam (keeps the refresh small).
        snapshot: inProgress ? attempt.liveSnapshot || null : null,
        snapshotAt: inProgress ? attempt.liveSnapshotAt || null : null,
      };
    });

    const stateOrder = { Writing: 0, Inactive: 1, Malpractice: 2, 'Auto-submitted': 3, Submitted: 4 };
    const flagged = (s) => Boolean(s.cameraIssue || s.phoneDetected || s.faceMissing);
    students.sort((a, b) => (Number(flagged(b)) - Number(flagged(a)))
      || (stateOrder[a.state] - stateOrder[b.state])
      || a.name.localeCompare(b.name));

    const count = (state) => students.filter((s) => s.state === state).length;
    return res.json({
      test: {
        id: assignment.id,
        title: assignment.title,
        status: assignment.status,
        durationMinutes: assignment.durationMinutes,
        endsAt: assignment.endsAt,
        totalQuestions,
      },
      summary: {
        started: students.length,
        writing: count('Writing'),
        inactive: count('Inactive'),
        flaggedNow: students.filter(flagged).length,
        malpractice: count('Malpractice'),
        submitted: count('Submitted') + count('Auto-submitted'),
      },
      generatedAt: new Date(now).toISOString(),
      students,
    });
  } catch (error) {
    console.error('Error in getLiveMonitor:', error);
    return res.status(500).json({ error: 'Failed to load the live monitor.' });
  }
};

// GET /api/admin/reports/students/:userId/activity — everything one student has done: practice
// problems solved and every submission (without code; open one to see it), and their exam history.
exports.getStudentActivity = async (req, res) => {
  try {
    const { userId } = req.params;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true, name: true, email: true, usn: true, department: true, phone: true, createdAt: true,
        lastLoginAt: true, loginCount: true, badgeTier: true, solvedProblemCount: true, collegeId: true,
      },
    });
    if (!user || !canAccessCollege(req.user, user.collegeId)) return res.status(404).json({ error: 'Student not found.' });

    const [submissions, examResults, attempts] = await Promise.all([
      prisma.submission.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        select: { id: true, problemId: true, status: true, language: true, createdAt: true, timeMs: true },
      }),
      prisma.assessmentSubmission.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        select: { id: true, assignmentId: true, totalScore: true, maxScore: true, percentage: true, theoryScore: true, codingScore: true, createdAt: true },
      }),
      prisma.testAttempt.findMany({
        where: { userId: user.id },
        orderBy: [{ startedAt: 'desc' }],
        select: { id: true, assignmentId: true, status: true, startedAt: true, finishedAt: true, interruptionCount: true, finishReason: true },
      }),
    ]);

    const problemIds = [...new Set(submissions.map((s) => String(s.problemId)).filter(Boolean))];
    const assignmentIds = [...new Set([...examResults, ...attempts].map((r) => String(r.assignmentId)).filter(Boolean))];
    const [problems, assignments] = await Promise.all([
      problemIds.length ? prisma.problem.findMany({ where: { id: { in: problemIds } }, select: { id: true, title: true, difficulty: true, type: true } }) : [],
      assignmentIds.length ? prisma.testAssignment.findMany({ where: { id: { in: assignmentIds } }, select: { id: true, title: true, status: true } }) : [],
    ]);
    const problemById = new Map(problems.map((p) => [String(p.id), p]));
    const assignmentById = new Map(assignments.map((a) => [String(a.id), a]));
    const difficultyOf = (p) => (p?.difficulty ? toClientDifficulty(p.difficulty) : 'Unknown');

    // Per problem: attempts, when first tried, when first solved.
    const byProblem = new Map();
    [...submissions].reverse().forEach((s) => {
      const key = String(s.problemId);
      const entry = byProblem.get(key) || { problemId: key, attempts: 0, firstTriedAt: s.createdAt, solvedAt: null, languages: new Set() };
      entry.attempts += 1;
      if (s.language) entry.languages.add(s.language);
      if (s.status === 'ACCEPTED' && !entry.solvedAt) entry.solvedAt = s.createdAt;
      byProblem.set(key, entry);
    });
    const problemRows = [...byProblem.values()].map((entry) => {
      const problem = problemById.get(entry.problemId);
      return {
        problemId: entry.problemId,
        title: problem?.title || 'Deleted problem',
        difficulty: difficultyOf(problem),
        attempts: entry.attempts,
        solved: Boolean(entry.solvedAt),
        firstTriedAt: entry.firstTriedAt,
        solvedAt: entry.solvedAt,
        languages: [...entry.languages],
      };
    }).sort((a, b) => new Date(b.solvedAt || b.firstTriedAt) - new Date(a.solvedAt || a.firstTriedAt));

    const solvedRows = problemRows.filter((p) => p.solved);
    const solvedByDifficulty = solvedRows.reduce((acc, p) => ({ ...acc, [p.difficulty]: (acc[p.difficulty] || 0) + 1 }), {});
    const languages = submissions.reduce((acc, s) => ({ ...acc, [s.language || 'unknown']: (acc[s.language || 'unknown'] || 0) + 1 }), {});
    const activeDays = new Set(submissions.map((s) => new Date(s.createdAt).toISOString().slice(0, 10))).size;
    const accepted = submissions.filter((s) => s.status === 'ACCEPTED').length;

    // Exams: one row per test (latest attempt + its graded result).
    const resultByTest = new Map();
    examResults.forEach((r) => { if (!resultByTest.has(String(r.assignmentId))) resultByTest.set(String(r.assignmentId), r); });
    const seenTests = new Set();
    const exams = attempts.filter((a) => {
      const key = String(a.assignmentId);
      if (seenTests.has(key)) return false;
      seenTests.add(key);
      return true;
    }).map((attempt) => {
      const result = resultByTest.get(String(attempt.assignmentId)) || null;
      const resultLabel = attempt.status === 'INTERRUPTED'
        ? 'Malpractice'
        : result ? (attempt.status === 'SUBMITTED' ? 'Submitted' : 'Auto-submitted')
          : attempt.status === 'IN_PROGRESS' ? 'In progress' : 'Not submitted';
      return {
        assignmentId: attempt.assignmentId,
        title: assignmentById.get(String(attempt.assignmentId))?.title || 'Deleted test',
        startedAt: attempt.startedAt,
        finishedAt: attempt.finishedAt,
        result: resultLabel,
        score: result ? result.totalScore : null,
        maxScore: result ? result.maxScore : null,
        percentage: result ? result.percentage : null,
        warnings: Number(attempt.interruptionCount || 0),
        finishReason: attempt.finishReason || '',
      };
    });

    return res.json({
      student: { ...user, name: formatStudentName(user), usn: formatStudentUsn(user) },
      stats: {
        problemsSolved: solvedRows.length,
        problemsTried: problemRows.length,
        totalSubmissions: submissions.length,
        acceptedSubmissions: accepted,
        acceptanceRate: submissions.length ? Math.round((accepted / submissions.length) * 100) : 0,
        solvedByDifficulty,
        languages,
        activeDays,
        firstActivityAt: submissions.length ? submissions[submissions.length - 1].createdAt : null,
        lastActivityAt: submissions.length ? submissions[0].createdAt : null,
        examsTaken: exams.length,
      },
      problems: problemRows,
      submissions: submissions.slice(0, 100).map((s) => ({
        id: s.id,
        problemId: s.problemId,
        title: problemById.get(String(s.problemId))?.title || 'Deleted problem',
        difficulty: difficultyOf(problemById.get(String(s.problemId))),
        status: s.status,
        language: s.language,
        createdAt: s.createdAt,
        timeMs: s.timeMs ?? null,
      })),
      exams,
    });
  } catch (error) {
    console.error('Error in getStudentActivity:', error);
    return res.status(500).json({ error: 'Failed to load student activity.' });
  }
};
