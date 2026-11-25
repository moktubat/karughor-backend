import { Request, Response, NextFunction } from 'express';
import {
    generateOtp, hashOtp, verifyOtp, OTP_MAX_ATTEMPTS, OTP_RESEND_COOLDOWN_MS, OTP_TTL_MS,
} from '../services/otp.service.js';
import User, { IUser } from '../models/User.model.js';
import Admin, { IAdmin } from '../models/Admin.model.js';
import { generateToken } from '../config/jwt.js';
import { ApiError } from '../utils/ApiError.js';
import { successResponse } from '../utils/ApiResponse.js';
import { sendMail } from '../config/email.js';
import { welcomeEmailTemplate, forgotPasswordEmailTemplate } from '../utils/emailTemplates.js';

const getCookieOptions = () => ({
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    maxAge: 30 * 24 * 60 * 60 * 1000,
    path: '/',
});

export const register = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { fullName, phone, email, password } = req.body;

        const existingUser = await User.findOne({ phone });
        if (existingUser) throw new ApiError(400, 'Phone number already registered');

        const user = await User.create({ fullName, phone, email: email || undefined, password, isGuest: false });

        const token = generateToken({ userId: user._id.toString(), phone: user.phone });
        res.cookie('user_token', token, getCookieOptions());

        if (email) {
            sendMail({
                to: email,
                subject: '🎉 Welcome to Karughor — Your Account is Ready!',
                html: welcomeEmailTemplate({ fullName, phone, email }),
            }).catch(() => { });
        }

        successResponse(res, {
            user: { id: user._id, fullName: user.fullName, phone: user.phone, email: user.email },
            token,
        }, 'Registration successful', 201);
    } catch (error) {
        next(error);
    }
};

export const login = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { phone, password } = req.body;

        const user: IUser | null = await User.findOne({ phone }).select('+password');
        if (!user || !user.password) throw new ApiError(401, 'Invalid credentials');

        const isMatch = await user.comparePassword(password);
        if (!isMatch) throw new ApiError(401, 'Invalid credentials');

        const token = generateToken({ userId: user._id.toString(), phone: user.phone });
        res.cookie('user_token', token, getCookieOptions());

        successResponse(res, {
            user: { id: user._id, fullName: user.fullName, phone: user.phone, email: user.email },
            token,
        }, 'Login successful');
    } catch (error) {
        next(error);
    }
};

// ── Password reset (HIGH-03, MED-03) ──────────────────────────────────────────
// - One generic response for every phone (registered or not, with or without
//   an email), so the endpoint cannot be used to discover accounts.
// - The email is sent without awaiting it, so response time does not depend on
//   whether an account exists.
// - Codes are stored as an account-bound HMAC, expire after 10 minutes, can be
//   re-requested after 60 s, and are invalidated after 5 wrong attempts.

const FORGOT_PASSWORD_MESSAGE =
    "If this phone number belongs to an account with an email address, we've sent a 6-digit code to that email. It expires in 10 minutes.";
const INVALID_CODE_MESSAGE = 'Invalid or expired code. Please request a new one.';

const clearResetCode = (userId: unknown) =>
    User.updateOne({ _id: userId }, { $unset: { resetOTP: 1, resetOTPExpiry: 1, resetOTPSentAt: 1 }, $set: { resetOTPAttempts: 0 } });

export const forgotPassword = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { phone } = req.body as { phone: string };
        const user = await User.findOne({ phone }).select('+resetOTPSentAt +email');

        const inCooldown = !!user?.resetOTPSentAt && Date.now() - user.resetOTPSentAt.getTime() < OTP_RESEND_COOLDOWN_MS;

        if (user && user.email && user.isActive && !inCooldown) {
            const code = generateOtp();
            await User.updateOne(
                { _id: user._id },
                {
                    $set: {
                        resetOTP: hashOtp('password-reset', user._id.toString(), code),
                        resetOTPExpiry: new Date(Date.now() + OTP_TTL_MS),
                        resetOTPAttempts: 0,
                        resetOTPSentAt: new Date(),
                    },
                },
            );
            sendMail({
                to: user.email,
                subject: '🔐 Your Karughor Password Reset OTP',
                html: forgotPasswordEmailTemplate({
                    fullName: user.fullName,
                    phone: user.phone,
                    otp: code,
                    expiresInMinutes: OTP_TTL_MS / 60000,
                }),
            })
                .then(async (sent) => {
                    if (!sent) {
                        console.error('[auth] password-reset email could not be sent');
                        await clearResetCode(user._id);
                    }
                })
                .catch(() => undefined);
        }

        return successResponse(res, null, FORGOT_PASSWORD_MESSAGE);
    } catch (err) {
        next(err);
    }
};

export const resetPassword = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { phone, otp, newPassword } = req.body as { phone: string; otp: string; newPassword: string };
        const found = await User.findOne({ phone }).select('_id');
        if (!found) throw new ApiError(400, INVALID_CODE_MESSAGE);

        // Reserve one attempt atomically, so parallel guesses cannot exceed the limit.
        const reserved = await User.findOneAndUpdate(
            {
                _id: found._id,
                resetOTP: { $exists: true },
                resetOTPExpiry: { $gt: new Date() },
                resetOTPAttempts: { $lt: OTP_MAX_ATTEMPTS },
            },
            { $inc: { resetOTPAttempts: 1 } },
            { new: true, projection: { _id: 1 } },
        );
        if (!reserved) throw new ApiError(400, INVALID_CODE_MESSAGE);
        const user = await User.findById(reserved._id).select('+resetOTP +resetOTPAttempts +password');
        if (!user) throw new ApiError(400, INVALID_CODE_MESSAGE);

        if (!verifyOtp('password-reset', user._id.toString(), otp, user.resetOTP)) {
            if ((user.resetOTPAttempts ?? 0) >= OTP_MAX_ATTEMPTS) await clearResetCode(user._id);
            throw new ApiError(400, INVALID_CODE_MESSAGE);
        }

        user.password = newPassword;
        user.resetOTP = undefined;
        user.resetOTPExpiry = undefined;
        user.resetOTPSentAt = undefined;
        user.resetOTPAttempts = 0;
        await user.save();

        return successResponse(res, null, 'Password reset successfully. You can now log in.');
    } catch (err) {
        next(err);
    }
};

export const adminLogin = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { email, password } = req.body;

        const admin = await Admin.findOne({ email }).select('+password');
        if (!admin || !admin.password) throw new ApiError(401, 'Invalid credentials');

        const isMatch = await admin.comparePassword(password);
        if (!isMatch) throw new ApiError(401, 'Invalid credentials');

        admin.lastLogin = new Date();
        await admin.save();

        const token = generateToken({ adminId: admin._id.toString(), email: admin.email, role: admin.role });
        res.cookie('admin_token', token, getCookieOptions());

        successResponse(res, {
            admin: { id: admin._id, fullName: admin.fullName, email: admin.email, role: admin.role },
            token,
        }, 'Admin login successful');
    } catch (error) {
        next(error);
    }
};

export const logout = (req: Request, res: Response) => {
    res.clearCookie('user_token', { ...getCookieOptions(), maxAge: 0 });
    successResponse(res, null, 'Logged out successfully');
};

export const adminLogout = (req: Request, res: Response) => {
    res.clearCookie('admin_token', { ...getCookieOptions(), maxAge: 0 });
    successResponse(res, null, 'Admin logged out successfully');
};