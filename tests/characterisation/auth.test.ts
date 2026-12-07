/**
 * Characterisation tests: authentication (QA-01). See orders.test.ts for the
 * "KNOWN DEFECT" convention.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import User from '../../src/models/User.model.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createUser } from '../helpers/factories.js';

useTestDb();

const registration = {
    fullName: 'New Person',
    phone: '01900000050',
    email: '',
    password: 'GoodPass1',
    confirmPassword: 'GoodPass1',
};

describe('POST /api/auth/register', () => {
    it('creates the user with a hashed password and returns a token plus an httpOnly cookie', async () => {
        const res = await request(app).post('/api/auth/register').send(registration);
        expect(res.status).toBe(201);
        expect(res.body.data.token).toEqual(expect.any(String));
        expect(res.body.data.user.phone).toBe(registration.phone);
        const cookie = String(res.headers['set-cookie']);
        expect(cookie).toMatch(/user_token=/);
        expect(cookie).toMatch(/HttpOnly/i);
        const stored = await User.findOne({ phone: registration.phone }).select('+password');
        expect(stored!.password).not.toBe(registration.password);
    });

    it('rejects a duplicate phone with 400', async () => {
        await request(app).post('/api/auth/register').send(registration);
        const res = await request(app).post('/api/auth/register').send(registration);
        expect(res.status).toBe(400);
    });

    it('rejects a weak password and mismatched confirmation', async () => {
        const weak = await request(app).post('/api/auth/register').send({ ...registration, password: 'weak', confirmPassword: 'weak' });
        expect(weak.status).toBe(400);
        const mismatch = await request(app).post('/api/auth/register').send({ ...registration, confirmPassword: 'Other1234' });
        expect(mismatch.status).toBe(400);
    });
});

describe('POST /api/auth/login', () => {
    it('logs in with the right password and rejects the wrong one with the same message', async () => {
        const { user } = await createUser();
        const ok = await request(app).post('/api/auth/login').send({ phone: user.phone, password: 'UserPass1' });
        expect(ok.status).toBe(200);
        expect(ok.body.data.token).toEqual(expect.any(String));

        const bad = await request(app).post('/api/auth/login').send({ phone: user.phone, password: 'nope' });
        const unknown = await request(app).post('/api/auth/login').send({ phone: '01900000077', password: 'nope' });
        expect(bad.status).toBe(401);
        expect(unknown.status).toBe(401);
        expect(bad.body.error.message).toBe(unknown.body.error.message);
    });
});

describe('Admin auth', () => {
    it('logs an admin in and serves /auth/admin/me', async () => {
        const { admin } = await createAdmin();
        const login = await request(app).post('/api/auth/admin/login').send({ email: admin.email, password: 'AdminPass1' });
        expect(login.status).toBe(200);
        const me = await request(app).get('/api/auth/admin/me').set('Authorization', `Bearer ${login.body.data.token}`);
        expect(me.status).toBe(200);
    });

    it('does not accept a user token on admin routes, nor an admin token on user routes', async () => {
        const { token: userToken } = await createUser();
        const { token: adminToken } = await createAdmin();
        expect((await request(app).get('/api/auth/admin/me').set('Authorization', `Bearer ${userToken}`)).status).toBe(401);
        expect((await request(app).get('/api/users/profile').set('Authorization', `Bearer ${adminToken}`)).status).toBe(401);
    });
});

describe('Forgot password', () => {
    it('returns the same success message for an unknown phone (no enumeration on that branch)', async () => {
        const res = await request(app).post('/api/auth/forgot-password').send({ phone: '01900000088' });
        expect(res.status).toBe(200);
    });

    // Was "KNOWN DEFECT MED-03: reveals that a phone is registered but has no email" — fixed in MED-03.
    it('gives the same 200 for a registered phone without an email', async () => {
        const { user } = await createUser();
        const res = await request(app).post('/api/auth/forgot-password').send({ phone: user.phone });
        expect(res.status).toBe(200);
    });
});
