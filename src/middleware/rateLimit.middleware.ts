import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { Request } from 'express';

// HIGH-01: per-IP limiters only work when Express knows the real client IP.
// app.ts sets `trust proxy` (see TRUST_PROXY_HOPS) so req.ip is the visitor,
// not Render's proxy. The per-account limiters below add a second key so an
// attacker rotating IPs still cannot hammer one account.

const tooMany = (message: string) => ({
    success: false,
    error: { message, statusCode: 429 },
});

const common = { standardHeaders: true, legacyHeaders: false } as const;

/** Digits only, Bangladeshi numbers folded to 01XXXXXXXXX, so "+880 1…" and "01…" share a bucket. */
export const normalisePhoneKey = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    let d = raw.replace(/\D/g, '');
    if (d.startsWith('880')) d = '0' + d.slice(3);
    return d.length >= 6 ? d : null;
};

const accountKey = (prefix: string, pick: (req: Request) => string | null) => (req: Request) => {
    const id = pick(req);
    // No identifier in the body: fall back to the client IP (IPv6-safe /56 subnet).
    return id ? `${prefix}:${id}` : `${prefix}:ip:${ipKeyGenerator(req.ip ?? '')}`;
};

const phoneFromBody = (req: Request) => normalisePhoneKey(req.body?.phone);
const emailFromBody = (req: Request) =>
    typeof req.body?.email === 'string' && req.body.email.trim() ? req.body.email.trim().toLowerCase() : null;

// ── Per IP ────────────────────────────────────────────────────────────────────

// 300 requests / 15 min per IP across the whole API.
export const generalLimiter = rateLimit({
    ...common,
    windowMs: 15 * 60 * 1000,
    max: 300,
    message: tooMany('Too many requests. Please try again later.'),
});

// Register / login / admin login: 10 attempts / 15 min per IP.
export const authLimiter = rateLimit({
    ...common,
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: tooMany('Too many login attempts. Please try again in 15 minutes.'),
});

// Forgot / reset password: 5 requests / hour per IP.
export const otpLimiter = rateLimit({
    ...common,
    windowMs: 60 * 60 * 1000,
    max: 5,
    message: tooMany('Too many OTP requests. Please try again in an hour.'),
});

// ── Per account ───────────────────────────────────────────────────────────────

// Failed logins per phone number: 10 / 15 min, from any IP. Successful logins
// are not counted, so the real owner is not locked out after logging in.
export const userLoginAccountLimiter = rateLimit({
    ...common,
    windowMs: 15 * 60 * 1000,
    max: 10,
    skipSuccessfulRequests: true,
    keyGenerator: accountKey('login', phoneFromBody),
    message: tooMany('Too many failed attempts for this account. Please try again in 15 minutes.'),
});

// Failed admin logins per email: 5 / 15 min, from any IP.
export const adminLoginAccountLimiter = rateLimit({
    ...common,
    windowMs: 15 * 60 * 1000,
    max: 5,
    skipSuccessfulRequests: true,
    keyGenerator: accountKey('admin-login', emailFromBody),
    message: tooMany('Too many failed attempts for this account. Please try again in 15 minutes.'),
});

// Reset codes requested per phone: 3 / hour, from any IP.
export const forgotPasswordAccountLimiter = rateLimit({
    ...common,
    windowMs: 60 * 60 * 1000,
    max: 3,
    keyGenerator: accountKey('forgot', phoneFromBody),
    message: tooMany('Too many OTP requests. Please try again in an hour.'),
});

// Reset attempts per phone: 10 / hour, from any IP (the OTP itself also locks
// after 5 wrong codes — HIGH-03).
export const resetPasswordAccountLimiter = rateLimit({
    ...common,
    windowMs: 60 * 60 * 1000,
    max: 10,
    keyGenerator: accountKey('reset', phoneFromBody),
    message: tooMany('Too many attempts. Please try again in an hour.'),
});

// ── Guest order tracking (CRIT-01b) ───────────────────────────────────────────

// All tracking requests per IP: 20 / hour.
export const trackOrderIpLimiter = rateLimit({
    ...common,
    windowMs: 60 * 60 * 1000,
    max: 20,
    message: tooMany('Too many tracking requests. Please try again later.'),
});

const orderNumberFromBody = (req: Request) =>
    typeof req.body?.orderNumber === 'string' && req.body.orderNumber.trim()
        ? req.body.orderNumber.trim().toUpperCase()
        : null;

// FAILED lookups per order number: 5 / hour from any IP, so the phone number
// on one order cannot be brute-forced. Successful lookups are not counted.
export const trackOrderNumberLimiter = rateLimit({
    ...common,
    windowMs: 60 * 60 * 1000,
    max: 5,
    skipSuccessfulRequests: true,
    keyGenerator: accountKey('track', orderNumberFromBody),
    message: tooMany('Too many attempts for this order. Please try again later.'),
});
