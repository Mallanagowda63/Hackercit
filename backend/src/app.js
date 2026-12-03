require('dotenv').config({ override: true });
const express = require('express');
const cors = require('cors');
const pino = require('pino');
const pinoHttp = require('pino-http');
const prisma = require('./prismaClient');

// Never write login tokens or cookies to the logs.
const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: ['req.headers.authorization', 'req.headers.cookie'],
});
const app = express();
// Query values are plain text only (no ?a[b]=c objects), and Express does not announce itself.
app.set('query parser', 'simple');
app.disable('x-powered-by');

app.use(express.json({ limit: '5mb' }));
app.use(cors());
app.use(pinoHttp({ logger }));

const authRoutes = require('./routes/auth');
const { ensureDefaultAdmin } = require('./controllers/authController');

ensureDefaultAdmin().catch((err) => console.error('Admin seed error:', err));
require('./lib/collegeScope').ensureColleges().catch((err) => console.error('College setup error:', err));
const notificationRoutes = require('./routes/notification');
const problemRoutes = require('./routes/problem');
const runRoutes = require('./routes/run');
const submissionRoutes = require('./routes/submission');
const testRoutes = require('./routes/test');
const reportsRoutes = require('./routes/reports');
const proctoringRoutes = require('./routes/proctoring');
const challengeRoutes = require('./routes/challenge');

app.use('/api/auth', authRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/problems', problemRoutes);
app.use('/api/run', runRoutes);
app.use('/api/submissions', submissionRoutes);
app.use('/api/tests', testRoutes);
app.use('/api/admin/reports', reportsRoutes);
app.use('/api/admin/reviews', require('./routes/reviews'));
app.use('/api/proctoring', proctoringRoutes);
app.use('/api/challenges', challengeRoutes);
app.use('/api/admin/announcements', require('./routes/announcements'));
app.use('/api/admin/feedback', require('./routes/adminFeedback'));
app.use('/api/ai-hire', require('./routes/aiHire'));
app.use('/api/admin/ai-hire', require('./routes/adminAiHire'));
app.use('/api/colleges', require('./routes/colleges'));

async function health(req, res) {
  const database = await prisma.$ping()
    .then(() => ({ ok: true }))
    .catch((error) => ({ ok: false, error: error.message || 'Database health check failed.' }));
  const ok = database.ok;

  return res.status(ok ? 200 : 503).json({
    ok,
    service: 'backend',
    database,
    execution: {
      mode: 'direct',
    },
  });
}

app.get('/health', health);
app.get('/api/health', health);

module.exports = { app, logger };
