const express = require('express');
const router = express.Router();
const controller = require('../controllers/reviewController');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');

router.use(requireAuth);
router.use(requireRole('ADMIN'));
router.get('/', controller.list);
router.post('/:id', controller.review);

module.exports = router;
