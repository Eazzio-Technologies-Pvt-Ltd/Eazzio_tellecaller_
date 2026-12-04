const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const salaryController = require('../controllers/salaryController');

// Telecaller read-only
router.get('/my', authMiddleware('telecaller'), salaryController.getMySalaryAndTargets);

// Admin salary plans, assignments, payroll, sales approval & audit logs
router.get('/plans', authMiddleware('admin'), salaryController.listPlans);
router.post('/plans', authMiddleware('admin'), salaryController.createPlan);
router.put('/plans/:id', authMiddleware('admin'), salaryController.updatePlan);
router.delete('/plans/:id', authMiddleware('admin'), salaryController.deletePlan);

router.get('/assignments', authMiddleware('admin'), salaryController.listAssignments);
router.post('/assignments', authMiddleware('admin'), salaryController.assignPlan);

router.get('/payroll', authMiddleware('admin'), salaryController.getPayroll);
router.delete('/payroll/:id', authMiddleware('admin'), salaryController.deletePayroll);
router.post('/payroll/:id/adjust', authMiddleware('admin'), salaryController.addAdjustment);
router.post('/payroll/:id/approve', authMiddleware('admin'), salaryController.approvePayroll);
router.post('/payroll/:id/mark-paid', authMiddleware('admin'), salaryController.markPaid);
router.get('/payroll/export', authMiddleware('admin'), salaryController.exportPayrollCsv);

router.get('/sales', authMiddleware('admin'), salaryController.listSalesForAdmin);
router.put('/sales/:id/review', authMiddleware('admin'), salaryController.reviewSale);
router.get('/audit-logs', authMiddleware('admin'), salaryController.getAuditLogs);

module.exports = router;
