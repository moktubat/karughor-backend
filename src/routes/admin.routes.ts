import express from 'express';
import {
    getDashboardStats,
    getRevenueStats,
    getAdminProfile,
    updateAdminProfile,
    changeAdminPassword,
    getAdminStats
} from '../controllers/admin.controller.js';
import { authenticateAdmin } from '../middleware/admin.middleware.js';
import { validate } from '../middleware/validator.middleware.js';
import { changePasswordSchema } from '../middleware/password.policy.js';
import { updateAdminProfileSchema } from '../middleware/profile.validator.js';

const router = express.Router();

router.use(authenticateAdmin); // All routes require admin auth

router.get('/dashboard/stats', getDashboardStats);
router.get('/revenue/stats', getRevenueStats);
router.get('/stats', getAdminStats);
router.get('/profile', getAdminProfile);
router.put('/profile', validate(updateAdminProfileSchema), updateAdminProfile);
router.put('/profile/password', validate(changePasswordSchema), changeAdminPassword);

export default router;
