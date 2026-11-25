import express from 'express';
import { getSettings, updateSettings } from '../controllers/settings.controller.js';
import { authenticateAdmin } from '../middleware/admin.middleware.js';
import { validate } from '../middleware/validator.middleware.js';
import { updateSettingsSchema } from '../middleware/settings.validator.js';

const router = express.Router();

router.get('/', getSettings);
router.put('/', authenticateAdmin, validate(updateSettingsSchema), updateSettings);

export default router;
