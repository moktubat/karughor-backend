/**
 * HIGH-01 — rate limiters key on the real client IP (trust proxy) and on the
 * account, so neither one shared proxy IP nor IP rotation defeats them.
 * This file uses the REAL limiters (the global setup mocks them out).
 */
import { describe, expect, it, vi } from 'vitest';
vi.unmock('../../src/middleware/rateLimit.middleware.js');

import request from 'supertest';
import app from '../../src/app.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createUser } from '../helpers/factories.js';

useTestDb();

let ipSeq = 0;
const freshIp = () => `203.0.113.${++ipSeq}`; // TEST-NET-3 documentation range

const login = (ip: string, phone: string, password = 'wrong-password') =>
    request(app).post('/api/auth/login').set('X-Forwarded-For', ip).send({ phone, password });

describe('HIGH-01 rate limiting', () => {
    it('trusts exactly one proxy hop', () => {
        expect(app.get('trust proxy')).toBe(1);
    });

    it('per-IP limit: the 11th login attempt from one IP is refused, another IP is not', async () => {
        const ip = freshIp();
        for (let i = 0; i < 10; i++) {
            expect((await login(ip, `0170000${String(i).padStart(4, '0')}`)).status).toBe(401);
        }
        expect((await login(ip, '01700009999')).status).toBe(429);
        expect((await login(freshIp(), '01700009998')).status).toBe(401);
    });

    it('a spoofed left-most X-Forwarded-For entry does not create a new bucket', async () => {
        const realIp = freshIp();
        for (let i = 0; i < 10; i++) {
            await request(app)
                .post('/api/auth/login')
                .set('X-Forwarded-For', `198.51.100.${i}, ${realIp}`)
                .send({ phone: `0171000${String(i).padStart(4, '0')}`, password: 'x' });
        }
        const res = await request(app)
            .post('/api/auth/login')
            .set('X-Forwarded-For', `198.51.100.250, ${realIp}`)
            .send({ phone: '01710009999', password: 'x' });
        expect(res.status).toBe(429);
    });

    it('per-account limit: 10 failed logins for one phone from rotating IPs lock that phone only', async () => {
        const { user } = await createUser();
        for (let i = 0; i < 10; i++) expect((await login(freshIp(), user.phone)).status).toBe(401);
        // Even the right password from a new IP is refused for now…
        expect((await login(freshIp(), user.phone, 'UserPass1')).status).toBe(429);
        // …and the same phone written differently shares the bucket.
        expect((await login(freshIp(), `+88${user.phone}`)).status).toBe(429);
        // Other accounts are unaffected.
        const { user: other } = await createUser();
        expect((await login(freshIp(), other.phone, 'UserPass1')).status).toBe(200);
    });

    it('successful logins do not count towards the per-account limit', async () => {
        const { user } = await createUser();
        for (let i = 0; i < 12; i++) expect((await login(freshIp(), user.phone, 'UserPass1')).status).toBe(200);
    });

    it('admin login is limited per email (5 failures)', async () => {
        const { admin } = await createAdmin();
        for (let i = 0; i < 5; i++) {
            const r = await request(app).post('/api/auth/admin/login').set('X-Forwarded-For', freshIp()).send({ email: admin.email, password: 'nope' });
            expect(r.status).toBe(401);
        }
        const blocked = await request(app).post('/api/auth/admin/login').set('X-Forwarded-For', freshIp()).send({ email: admin.email.toUpperCase(), password: 'AdminPass1' });
        expect(blocked.status).toBe(429);
    });

    it('forgot-password is limited per phone (3 / hour) across IPs', async () => {
        const phone = '01720000001';
        for (let i = 0; i < 3; i++) {
            expect((await request(app).post('/api/auth/forgot-password').set('X-Forwarded-For', freshIp()).send({ phone })).status).toBe(200);
        }
        const res = await request(app).post('/api/auth/forgot-password').set('X-Forwarded-For', freshIp()).send({ phone });
        expect(res.status).toBe(429);
        expect(res.body.error.statusCode).toBe(429);
    });
});
