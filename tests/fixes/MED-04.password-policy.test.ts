/**
 * MED-04 — one password policy (8–72 chars, upper, lower, digit) for
 * registration, reset, and user/admin password changes.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { passwordPolicy } from '../../src/middleware/password.policy.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createUser, otpFromEmail } from '../helpers/factories.js';
import { sentMail } from '../setup/testEnv.js';

useTestDb();

const WEAK = ['short1A', 'alllowercase1', 'ALLUPPERCASE1', 'NoDigitsHere', 'A1' + 'a'.repeat(71)];
const STRONG = 'GoodPass123';

describe('MED-04 password policy', () => {
    it('schema: accepts a strong password and rejects each weakness', () => {
        expect(passwordPolicy.safeParse(STRONG).success).toBe(true);
        for (const p of WEAK) expect(passwordPolicy.safeParse(p).success, p).toBe(false);
    });

    it('user change-password enforces the policy and still requires the current password', async () => {
        const { token } = await createUser();
        for (const p of WEAK) {
            const res = await request(app).put('/api/users/change-password').set('Authorization', `Bearer ${token}`).send({ currentPassword: 'UserPass1', newPassword: p });
            expect(res.status, p).toBe(400);
        }
        const same = await request(app).put('/api/users/change-password').set('Authorization', `Bearer ${token}`).send({ currentPassword: 'UserPass1', newPassword: 'UserPass1' });
        expect(same.status).toBe(400);
        const wrongCurrent = await request(app).put('/api/users/change-password').set('Authorization', `Bearer ${token}`).send({ currentPassword: 'Nope1234', newPassword: STRONG });
        expect(wrongCurrent.status).toBe(400);
        const ok = await request(app).put('/api/users/change-password').set('Authorization', `Bearer ${token}`).send({ currentPassword: 'UserPass1', newPassword: STRONG });
        expect(ok.status).toBe(200);
    });

    it('admin change-password enforces the policy (it had none)', async () => {
        const { admin, token } = await createAdmin();
        const weak = await request(app).put('/api/admin/profile/password').set('Authorization', `Bearer ${token}`).send({ currentPassword: 'AdminPass1', newPassword: '1' });
        expect(weak.status).toBe(400);
        const ok = await request(app).put('/api/admin/profile/password').set('Authorization', `Bearer ${token}`).send({ currentPassword: 'AdminPass1', newPassword: STRONG });
        expect(ok.status).toBe(200);
        const login = await request(app).post('/api/auth/admin/login').send({ email: admin.email, password: STRONG });
        expect(login.status).toBe(200);
    });

    it('password reset enforces the policy (it allowed 6 characters)', async () => {
        const { user } = await createUser({ email: 'policy@example.test' });
        sentMail.length = 0;
        await request(app).post('/api/auth/forgot-password').send({ phone: user.phone });
        const code = otpFromEmail(sentMail.at(-1)!.html);
        expect((await request(app).post('/api/auth/reset-password').send({ phone: user.phone, otp: code, newPassword: 'abcdef' })).status).toBe(400);
        expect((await request(app).post('/api/auth/reset-password').send({ phone: user.phone, otp: code, newPassword: STRONG })).status).toBe(200);
    });

    it('registration uses the same policy', async () => {
        const base = { fullName: 'Policy Person', phone: '01900000061', password: 'weakpass', confirmPassword: 'weakpass' };
        expect((await request(app).post('/api/auth/register').send(base)).status).toBe(400);
        expect((await request(app).post('/api/auth/register').send({ ...base, password: STRONG, confirmPassword: STRONG })).status).toBe(201);
    });
});
