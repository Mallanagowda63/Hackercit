const express = require('express');
const router = express.Router();
const controller = require('../controllers/problemController');
const { invalidateLiveSnapshot } = require('../controllers/testController');

// Question changes clear the cached problem list and the live-test data, once the change is done.
const clearsProblemCaches = (req, res, next) => {
  res.on('finish', () => {
    controller.clearProblemListCache();
    invalidateLiveSnapshot();
  });
  next();
};
const { requireAuth, requireRole, optionalAuth } = require('../middleware/authMiddleware');
const { requireSuperAdmin: superAdminOnly } = require('../controllers/collegeController');

router.get('/', optionalAuth, controller.list);
router.post('/web/check', requireAuth, requireRole('SETTER'), controller.checkWebDraft);
router.post('/data/run', requireAuth, requireRole('SETTER'), controller.runDataDraft);
router.post('/import', requireAuth, requireRole('ADMIN'), superAdminOnly, clearsProblemCaches, controller.importMany);
router.post('/upload-mcq-pdf', requireAuth, requireRole('SETTER'), controller.uploadMcqPdf);
router.post('/import-mcq-bulk', requireAuth, requireRole('SETTER'), clearsProblemCaches, controller.importBulkMcqs);
router.get('/:slug', optionalAuth, controller.get);
router.post('/', requireAuth, requireRole('SETTER'), clearsProblemCaches, controller.create);
router.put('/:id', requireAuth, requireRole('SETTER'), clearsProblemCaches, controller.update);
router.delete('/:id', requireAuth, requireRole('SETTER'), clearsProblemCaches, controller.remove);

module.exports = router;
