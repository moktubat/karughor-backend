import express from 'express';
import {
    getCategories,
    getCategoryBySlug,
    getCategoryCounts,
    getAllCategoriesAdmin,
} from '../controllers/category.controller.js';
import { authenticateAdmin } from '../middleware/admin.middleware.js';

const router = express.Router();

// ── Admin Routes ──────────────────────────────────────────────────────────────
// Registered BEFORE '/:slug' (HIGH-08) so admin paths are never read as a slug.
router.get('/admin/all', authenticateAdmin, getAllCategoriesAdmin);

// ── Public Routes ─────────────────────────────────────────────────────────────
router.get('/', getCategories);
router.get('/counts', getCategoryCounts);
router.get('/:slug', getCategoryBySlug);

export default router;
