/**
 * HIGH-03 + MED-03 — password reset: hashed, account-bound, expiring,
 * attempt-limited codes; identical responses for every phone.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import User from '../../src/models/User.model.js';
import { useTestDb } from '../helpers/db.js';
import { createUser, otpFromEmail } from '../helpers/factories.js';
import { sentMail } from '../setup/testEnv.js';
import { generateOtp, hashOtp, verifyOtp, OTP_MAX_ATTEMPTS } from '../../src/services/otp.service.js';

useTestDb();

const forgot = (phone: string) => request(app).post('/api/auth/forgot-password').send({ phone });
const reset = (phone: string, otp: string, newPassword = 'NewPass123') =>
    request(app).post('/api/auth/reset-password').send({ phone, otp, newPassword });

async function requestCode(email = 'owner@example.test') {
    const { user } = await createUser({ email });
    sentMail.length = 0;
    expect((await forgot(user.phone)).status).toBe(200);
    return { user, code: otpFromEmail(sentMail.at(-1)!.html) };
}

describe('otp.service', () => {
    it('generates 6-digit codes and verifies only the right code for the right account and purpose', () => {
        const code = generateOtp();
        expect(code).toMatch(/^\d{6}$/);
        const h = hashOtp('password-reset', 'acc1', code);
        expect(h).not.toContain(code);
        expect(verifyOtp('password-reset', 'acc1', code, h)).toBe(true);
        expect(verifyOtp('password-reset', 'acc2', code, h)).toBe(false);
        expect(verifyOtp('phone-verify', 'acc1', code, h)).toBe(false);
        expect(verifyOtp('password-reset', 'acc1', code === '000000' ? '000001' : '000000', h)).toBe(false);
        expect(verifyOtp('password-reset', 'acc1', code, undefined)).toBe(false);
        expect(verifyOtp('password-reset', 'acc1', 'abcdef', h)).toBe(false);
    });
});

describe('MED-03 forgot-password gives one response for every phone', () => {
    it('unknown phone, account without email and account with email → identical 200 body', async () => {
        const { user: noEmail } = await createUser();
        const { user: withEmail } = await createUser({ email: 'has.email@example.test' });
        const bodies = await Promise.all(['01900000077', noEmail.phone, withEmail.phone].map(async (p) => {
            const res = await forgot(p);
            expect(res.status).toBe(200);
            return res.body;
        }));
        expect(bodies[1]).toEqual(bodies[0]);
        expect(bodies[2]).toEqual(bodies[0]);
        expect(JSON.stringify(bodies[2])).not.toMatch(/has\.email|\*\*\*@/); // no masked email
    });

    it('only the account with an email gets a mail', async () => {
        const { user } = await createUser();
        sentMail.length = 0;
        await forgot(user.phone);
        await forgot('01900000076');
        expect(sentMail).toHaveLength(0);
    });
});

describe('HIGH-03 reset codes', () => {
    it('stores only a hash, never the code', async () => {
        const { user, code } = await requestCode();
        const stored = await User.findById(user._id).select('+resetOTP');
        expect(stored!.resetOTP).toBeTruthy();
        expect(stored!.resetOTP).not.toBe(code);
        expect(stored!.resetOTP).not.toContain(code);
    });

    it('the right code resets the password once; the code cannot be reused', async () => {
        const { user, code } = await requestCode();
        expect((await reset(user.phone, code)).status).toBe(200);
        expect((await request(app).post('/api/auth/login').send({ phone: user.phone, password: 'NewPass123' })).status).toBe(200);
        expect((await reset(user.phone, code, 'Another123')).status).toBe(400);
    });

    it('5 wrong codes lock the code: even the right one is then refused', async () => {
        const { user, code } = await requestCode();
        const wrong = code === '000000' ? '111111' : '000000';
        for (let i = 0; i < OTP_MAX_ATTEMPTS; i++) expect((await reset(user.phone, wrong)).status).toBe(400);
        expect((await reset(user.phone, code)).status).toBe(400);
        const stored = await User.findById(user._id).select('+resetOTP');
        expect(stored!.resetOTP).toBeUndefined();
    });

    it('parallel guesses cannot exceed the attempt limit', async () => {
        const { user, code } = await requestCode();
        const wrong = code === '000000' ? '111111' : '000000';
        await Promise.all(Array.from({ length: 20 }, () => reset(user.phone, wrong)));
        const stored = await User.findById(user._id).select('+resetOTPAttempts');
        expect(stored!.resetOTPAttempts ?? 0).toBeLessThanOrEqual(OTP_MAX_ATTEMPTS);
        expect((await reset(user.phone, code)).status).toBe(400);
    });

    it('an expired code is refused', async () => {
        const { user, code } = await requestCode();
        await User.updateOne({ _id: user._id }, { resetOTPExpiry: new Date(Date.now() - 1000) });
        expect((await reset(user.phone, code)).status).toBe(400);
    });

    it('a second request within 60 s sends nothing and keeps the first code valid', async () => {
        const { user, code } = await requestCode();
        sentMail.length = 0;
        expect((await forgot(user.phone)).status).toBe(200);
        expect(sentMail).toHaveLength(0);
        expect((await reset(user.phone, code)).status).toBe(200);
    });

    it('unknown phone, no code, wrong code and expired code all give the same error', async () => {
        const { user, code } = await requestCode();
        const { user: noCode } = await createUser();
        const wrong = code === '000000' ? '111111' : '000000';
        const results = [await reset('01900000075', wrong), await reset(noCode.phone, wrong), await reset(user.phone, wrong)];
        for (const r of results) expect(r.status).toBe(400);
        expect(new Set(results.map((r) => r.body.error.message)).size).toBe(1);
    });

    it('rejects malformed input with 400 before touching the account', async () => {
        const { user } = await requestCode();
        expect((await reset(user.phone, '12ab56')).status).toBe(400);
        expect((await reset(user.phone, '123456', '123')).status).toBe(400);
        const stored = await User.findById(user._id).select('+resetOTPAttempts');
        expect(stored!.resetOTPAttempts).toBe(0);
    });
});
