const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const directCallController = require('../controllers/directCallController');

// All routes require authentication
// GET  /api/direct-calls/stats/today  — must be before /:id if added later
router.get('/stats/today', auth(['telecaller', 'admin', 'superadmin']), directCallController.getTodayStats);

// GET  /api/direct-calls
router.get('/', auth(['telecaller', 'admin', 'superadmin']), directCallController.getDirectCallHistory);

// POST /api/direct-calls
router.post('/', auth(['telecaller']), directCallController.submitDirectCall);

module.exports = router;

