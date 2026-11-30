const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const auth = require('../middleware/auth');
const directCallController = require('../controllers/directCallController');

const recordingsDir = path.join(__dirname, '../uploads/recordings');
if (!fs.existsSync(recordingsDir)) {
  fs.mkdirSync(recordingsDir, { recursive: true });
}
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, recordingsDir),
  filename: (req, file, cb) => cb(null, `rec-${Date.now()}-${file.originalname}`),
});
const upload = multer({ storage });

// All routes require authentication
// GET  /api/direct-calls/stats/today  — must be before /:id if added later
router.get('/stats/today', auth(['telecaller', 'admin', 'superadmin']), directCallController.getTodayStats);

// GET  /api/direct-calls
router.get('/', auth(['telecaller', 'admin', 'superadmin']), directCallController.getDirectCallHistory);

// POST /api/direct-calls
router.post('/', auth(['telecaller']), upload.single('recording'), directCallController.submitDirectCall);

module.exports = router;

