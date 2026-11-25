import { createHmac, randomInt, timingSafeEqual } from 'crypto';

/**
 * One-time codes (HIGH-03). Channel-neutral: used for password reset by email
 * now, and for SMS phone verification later (CRIT-03).
 *
 * - Codes are never stored: only HMAC-SHA256(secret, "<purpose>:<accountId>:<code>"),
 *   so a database leak does not reveal live codes and a code is bound to one
 *   account and one purpose.
 * - Comparison is constant-time.
 * - Expiry, attempt limit and resend cooldown are enforced by the callers
 *   using the constants below.
 */
export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const OTP_LENGTH = 6;

const secret = () => {
    const s = process.env.OTP_SECRET || process.env.JWT_SECRET;
    if (!s) throw new Error('OTP_SECRET or JWT_SECRET must be set');
    return s;
};

export type OtpPurpose = 'password-reset' | 'phone-verify';

/** A uniformly random 6-digit code (leading zeros allowed). */
export const generateOtp = (): string => String(randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, '0');

export const hashOtp = (purpose: OtpPurpose, accountId: string, code: string): string =>
    createHmac('sha256', secret()).update(`${purpose}:${accountId}:${code}`).digest('hex');

/** Constant-time check of a candidate code against a stored hash. */
export const verifyOtp = (purpose: OtpPurpose, accountId: string, candidate: string, storedHash: string | undefined | null): boolean => {
    if (!storedHash || !/^\d+$/.test(candidate)) return false;
    const a = Buffer.from(hashOtp(purpose, accountId, candidate), 'hex');
    const b = Buffer.from(storedHash, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
};
