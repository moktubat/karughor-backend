import express from 'express';
import { getSettings, updateSettings } from '../controllers/settings.controller.js';
import { authenticateAdmin, optionalAdmin } from '../middleware/admin.middleware.js';
import { validate } from '../middleware/validator.middleware.js';
import { updateSettingsSchema } from '../middleware/settings.validator.js';

const router = express.Router();

// Public: storefront fields only; admins get the full document (LOW-25).
router.get('/', optionalAdmin, getSettings);
router.put('/', authenticateAdmin, validate(updateSettingsSchema), updateSettings);

export default router;
