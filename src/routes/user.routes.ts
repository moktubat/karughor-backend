import express from 'express';
import {
    getProfile, updateProfile, getWishlist,
    addToWishlist, removeFromWishlist, changePassword,
} from '../controllers/user.controller.js';
import { authenticate } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validator.middleware.js';
import { changePasswordSchema } from '../middleware/password.policy.js';
import { updateUserProfileSchema } from '../middleware/profile.validator.js';

const router = express.Router();

router.use(authenticate);

router.get('/profile', getProfile);
router.put('/profile', validate(updateUserProfileSchema), updateProfile);
router.put('/change-password', validate(changePasswordSchema), changePassword);
router.get('/wishlist', getWishlist);
router.post('/wishlist/:productId', addToWishlist);
router.delete('/wishlist/:productId', removeFromWishlist);

export default router;