const express = require('express');
const router = express.Router();
const controller = require('../controllers/authController');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { rateLimit, clientIp, text } = require('../lib/security');

const MINUTE = 60 * 1000;
// Password guessing: 10 wrong tries per account per 15 minutes, and 200 per address (a whole college lab can share one address).
const loginPerAccount = rateLimit({ name: 'login-account', windowMs: 15 * MINUTE, max: 10, key: (req) => text(req.body?.email).trim().toLowerCase() || clientIp(req), message: 'Too many wrong attempts for this account. Wait 15 minutes and try again.', failuresOnly: true });
const loginPerAddress = rateLimit({ name: 'login-ip', windowMs: 15 * MINUTE, max: 200, failuresOnly: true });
const registerLimit = rateLimit({ name: 'register', windowMs: 60 * MINUTE, max: 300 });
const resetLimit = rateLimit({ name: 'reset', windowMs: 15 * MINUTE, max: 10 });
const verifyLimit = rateLimit({ name: 'verify', windowMs: 15 * MINUTE, max: 30 });

router.post('/register', registerLimit, controller.register);
router.post('/login', loginPerAddress, loginPerAccount, controller.login);
router.get('/verify', verifyLimit, controller.verifyEmail);
router.post('/forgot', resetLimit, controller.forgotPassword);
router.post('/reset', resetLimit, controller.resetPassword);
router.get('/me', controller.me);
router.get('/students', requireAuth, requireRole('ADMIN'), controller.listStudents);
router.delete('/students/:id', requireAuth, requireRole('ADMIN'), controller.deleteStudent);

module.exports = router;
