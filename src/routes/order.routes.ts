import express from 'express';
import {
    createOrder,
    getOrderById,
    getUserOrders,
    getAllOrders,
    updateOrderStatus,
    cancelOrderByUser,
    trackOrder,
} from '../controllers/order.controller.js';
import { authenticate, authenticateUserOrAdmin } from '../middleware/auth.middleware.js';
import { authenticateAdmin } from '../middleware/admin.middleware.js';
import { validate } from '../middleware/validator.middleware.js';
import { createOrderSchema, trackOrderSchema } from '../middleware/order.validator.js';
import { trackOrderIpLimiter, trackOrderNumberLimiter } from '../middleware/rateLimit.middleware.js';

const router = express.Router();

// ── Admin routes — must come BEFORE /:id so /admin/all is not swallowed ──────
router.get('/admin/all', authenticateAdmin, getAllOrders);
router.patch('/admin/:id/status', authenticateAdmin, updateOrderStatus);

// ── Guest checkout (no auth required) ─────────────────────────────────────────
router.post('/guest', validate(createOrderSchema), createOrder);

// ── Guest order tracking: order number + phone, reduced view (CRIT-01b) ───────
router.post('/track', trackOrderIpLimiter, trackOrderNumberLimiter, validate(trackOrderSchema), trackOrder);

// ── Authenticated user routes ──────────────────────────────────────────────────
router.post('/', authenticate, validate(createOrderSchema), createOrder);
router.get('/my-orders', authenticate, getUserOrders);

// User cancel — must come before /:id
router.patch('/:id/cancel', authenticate, cancelOrderByUser);

// Admin status update via /:id/status (kept for backward compat with modal)
router.patch('/:id/status', authenticateAdmin, updateOrderStatus);

// Order details: owner or admin only (CRIT-01)
router.get('/:id', authenticateUserOrAdmin, getOrderById);

export default router;