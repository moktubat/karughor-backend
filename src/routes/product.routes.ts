import express from 'express';
import {
    createProduct,
    deleteProduct,
    getAdminProducts,
    getAllProducts,
    getLowStockProducts,
    getProductById,
    toggleProductStatus,
    updateProduct
} from '../controllers/product.controller.js';
import { authenticateAdmin, optionalAdmin } from '../middleware/admin.middleware.js';
import { upload } from '../config/multer.js';
import { validate } from '../middleware/validator.middleware.js';
import { validateObjectIdParam } from '../middleware/params.validator.js';
import { createProductSchema, updateProductSchema } from '../middleware/product.validator.js';

const router = express.Router();
const validId = validateObjectIdParam('id');

// Static admin routes are registered BEFORE any '/:id' route (HIGH-08), so a
// future single-segment admin path can never be captured as a product id.
router.get('/admin/low-stock', authenticateAdmin, getLowStockProducts);
router.get('/admin/all', authenticateAdmin, getAdminProducts);

// Public routes. optionalAdmin lets an admin open a hidden product (D-10).
router.get('/', getAllProducts);
router.get('/:id', validId, optionalAdmin, getProductById);

// Admin routes — validate() runs AFTER multer so it sees the multipart text
// fields; it strips unknown fields (HIGH-07). The id is checked after admin
// auth so unauthenticated callers always get 401.
router.post(
    '/',
    authenticateAdmin,
    upload.array('images', 5),
    validate(createProductSchema),
    createProduct
);
router.put(
    '/:id',
    authenticateAdmin,
    validId,
    upload.array('images', 5),
    validate(updateProductSchema),
    updateProduct
);
router.delete('/:id', authenticateAdmin, validId, deleteProduct);
router.patch('/:id/toggle', authenticateAdmin, validId, toggleProductStatus);

export default router;
