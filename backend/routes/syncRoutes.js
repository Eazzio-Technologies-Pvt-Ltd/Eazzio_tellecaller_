const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const syncController = require('../controllers/syncController');

router.get('/work-session/status', authMiddleware('telecaller'), syncController.getWorkSessionStatus);
router.post('/punch-in', authMiddleware('telecaller'), syncController.punchIn);
router.post('/punch-out', authMiddleware('telecaller'), syncController.punchOut);
router.get('/lead-numbers', authMiddleware('telecaller'), syncController.getLeadNumbers);
router.post('/batch', authMiddleware('telecaller'), syncController.syncBatch);

module.exports = router;
