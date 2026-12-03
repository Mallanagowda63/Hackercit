'use strict';
// Practice answers that an admin marks by hand: Excel workbooks and dashboards.
// (Answers given during a test are marked from the test report instead.)
const prisma = require('../prismaClient');
const { filterByScope, canAccessCollege } = require('../lib/collegeScope');
const { syncUserBadge } = require('../lib/badgeService');

const REVIEW_LANGUAGES = ['excel', 'dashboard'];

function parseAnswer(code) {
  try { return JSON.parse(code || 'null'); } catch { return null; }
}

// GET /api/admin/reviews?status=pending|reviewed|all
exports.list = async (req, res) => {
  try {
    const status = String(req.query.status || 'pending');
    const where = { language: { in: REVIEW_LANGUAGES } };
    if (status === 'pending') where.status = 'PENDING_REVIEW';
    let submissions = await prisma.submission.findMany({ where, orderBy: { createdAt: 'desc' } });
    submissions = submissions.filter((item) => !item.assignmentId);
    if (status === 'reviewed') submissions = submissions.filter((item) => item.status !== 'PENDING_REVIEW');
    submissions = filterByScope(req, submissions).slice(0, 300);

    const userIds = [...new Set(submissions.map((item) => String(item.userId)))];
    const problemIds = [...new Set(submissions.map((item) => String(item.problemId)))];
    const [users, problems] = await Promise.all([
      userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } } }) : [],
      problemIds.length ? prisma.problem.findMany({ where: { id: { in: problemIds } } }) : [],
    ]);
    const userById = new Map(users.map((user) => [String(user.id), user]));
    const problemById = new Map(problems.map((problem) => [String(problem.id), problem]));
    const pendingCount = filterByScope(req, (await prisma.submission.findMany({ where: { language: { in: REVIEW_LANGUAGES }, status: 'PENDING_REVIEW' } })).filter((item) => !item.assignmentId)).length;

    return res.json({
      pendingCount,
      reviews: submissions.map((item) => {
        const user = userById.get(String(item.userId)) || {};
        const problem = problemById.get(String(item.problemId)) || {};
        return {
          id: item.id,
          status: item.status,
          type: item.language,
          createdAt: item.createdAt,
          review: item.review || null,
          answer: parseAnswer(item.code),
          student: { id: user.id || item.userId, name: user.name || user.email || 'Student', email: user.email || '', usn: user.usn || '' },
          problem: {
            id: problem.id || item.problemId,
            title: problem.title || 'Deleted question',
            marks: problem.marks || 20,
            statement: problem.statement || '',
            rubric: problem.rubric || '',
            dataTables: Array.isArray(problem.dataTables) ? problem.dataTables : [],
          },
        };
      }),
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Could not load answers to review.' });
  }
};

// POST /api/admin/reviews/:id — { marks, feedback }
exports.review = async (req, res) => {
  try {
    const submission = await prisma.submission.findUnique({ where: { id: req.params.id } }).catch(() => null);
    if (!submission || !REVIEW_LANGUAGES.includes(submission.language)) return res.status(404).json({ error: 'Answer not found.' });
    const student = await prisma.user.findUnique({ where: { id: submission.userId } });
    if (!student || !canAccessCollege(req.user, student.collegeId)) return res.status(404).json({ error: 'Answer not found.' });
    const problem = await prisma.problem.findUnique({ where: { id: submission.problemId } }).catch(() => null);
    const maxMarks = Number(problem?.marks) || 20;
    const marks = Number(req.body?.marks);
    if (!Number.isFinite(marks) || marks < 0 || marks > maxMarks) return res.status(400).json({ error: `Marks must be between 0 and ${maxMarks}.` });
    const review = {
      marks: Math.round(marks * 100) / 100,
      maxMarks,
      feedback: String(req.body?.feedback || '').trim().slice(0, 4000),
      reviewedBy: req.user.name || req.user.email || String(req.user.id),
      reviewedAt: new Date().toISOString(),
    };
    const status = review.marks >= maxMarks ? 'ACCEPTED' : 'REVIEWED';
    const updated = await prisma.submission.update({ where: { id: submission.id }, data: { review, status } });
    await syncUserBadge(submission.userId).catch(() => {});
    return res.json({ id: updated.id, status, review });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Could not save the review.' });
  }
};
