const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const performanceController = require('../controllers/performanceController');

router.get('/telecaller', authMiddleware('telecaller'), performanceController.getTelecallerDashboard);
router.post('/sales', authMiddleware(['telecaller', 'admin']), performanceController.createSale);
router.get('/admin/overview', authMiddleware('admin'), performanceController.getAdminOverview);
router.get('/admin/telecallers/:id', authMiddleware('admin'), performanceController.getAdminTelecallerDetail);
router.get('/admin/devices', authMiddleware('admin'), performanceController.getAdminDevices);
router.get('/admin/export', authMiddleware('admin'), performanceController.exportAdminReportCsv);

module.exports = router;
