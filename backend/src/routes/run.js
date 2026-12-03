const express = require('express');
const router = express.Router();
const controller = require('../controllers/runController');
const { requireAuth } = require('../middleware/authMiddleware');
const { rateLimit } = require('../lib/security');

// Running code uses the Judge0 service, so only signed-in users can, and not endlessly.
const runLimit = rateLimit({ name: 'run', windowMs: 60 * 1000, max: 30, key: (req) => String(req.user?.id || ''), message: 'You are running code too often. Wait a minute and try again.' });

router.post('/', requireAuth, runLimit, controller.run);
router.post('/playground', requireAuth, runLimit, controller.playground);
router.get('/health', controller.health);

module.exports = router;
