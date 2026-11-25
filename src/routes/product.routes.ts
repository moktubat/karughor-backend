import express from 'express';
import {
    createProduct,
    deleteProduct,
    getAllProducts,
    getLowStockProducts,
    getProductById,
    toggleProductStatus,
    updateProduct
} from '../controllers/product.controller.js';
import { authenticateAdmin } from '../middleware/admin.middleware.js';
import { upload } from '../config/multer.js';
import { validate } from '../middleware/validator.middleware.js';
import { createProductSchema, updateProductSchema } from '../middleware/product.validator.js';

const router = express.Router();

// Public routes
router.get('/', getAllProducts);
router.get('/:id', getProductById);

// Admin routes — validate() runs AFTER multer so it sees the multipart text
// fields; it strips unknown fields (HIGH-07).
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
    upload.array('images', 5),
    validate(updateProductSchema),
    updateProduct
);
router.delete('/:id', authenticateAdmin, deleteProduct);
router.patch('/:id/toggle', authenticateAdmin, toggleProductStatus);
router.get('/admin/low-stock', authenticateAdmin, getLowStockProducts);

export default router;