/**
 * CRIT-01 (a) — GET /api/orders/:id requires the owning customer or an admin.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createUser, insertOrder } from '../helpers/factories.js';
import { generateToken } from '../../src/config/jwt.js';
import User from '../../src/models/User.model.js';

useTestDb();

describe('CRIT-01 GET /api/orders/:id', () => {
    it('no token → 401 and no order data', async () => {
        const order = await insertOrder();
        const res = await request(app).get(`/api/orders/${order.id}`);
        expect(res.status).toBe(401);
        expect(JSON.stringify(res.body)).not.toContain(order.customer.phone);
    });

    it('another customer → 404, indistinguishable from a missing order', async () => {
        const { user: owner } = await createUser();
        const { token: other } = await createUser();
        const order = await insertOrder({ customer: { userId: owner._id } });
        const theirs = await request(app).get(`/api/orders/${order.id}`).set('Authorization', `Bearer ${other}`);
        const missing = await request(app).get('/api/orders/64b000000000000000000000').set('Authorization', `Bearer ${other}`);
        expect(theirs.status).toBe(404);
        expect(theirs.body).toEqual(missing.body);
    });

    it('a guest order is not readable by a customer who merely shares its phone', async () => {
        const { user, token } = await createUser();
        const order = await insertOrder({ customer: { phone: user.phone } });
        expect((await request(app).get(`/api/orders/${order.id}`).set('Authorization', `Bearer ${token}`)).status).toBe(404);
    });

    it('the owner → 200 with full details', async () => {
        const { user, token } = await createUser();
        const order = await insertOrder({ customer: { userId: user._id } });
        const res = await request(app).get(`/api/orders/${order.id}`).set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.data.order.orderNumber).toBe(order.orderNumber);
    });

    it('the owner via the httpOnly cookie → 200', async () => {
        const { user, token } = await createUser();
        const order = await insertOrder({ customer: { userId: user._id } });
        const res = await request(app).get(`/api/orders/${order.id}`).set('Cookie', `user_token=${token}`);
        expect(res.status).toBe(200);
    });

    it('an admin → 200 for any order (header or cookie)', async () => {
        const { token } = await createAdmin();
        const order = await insertOrder();
        expect((await request(app).get(`/api/orders/${order.id}`).set('Authorization', `Bearer ${token}`)).status).toBe(200);
        expect((await request(app).get(`/api/orders/${order.id}`).set('Cookie', `admin_token=${token}`)).status).toBe(200);
    });

    it('an invalid bearer token does not hide a valid cookie session', async () => {
        const { user, token } = await createUser();
        const order = await insertOrder({ customer: { userId: user._id } });
        const res = await request(app)
            .get(`/api/orders/${order.id}`)
            .set('Authorization', 'Bearer not.a.jwt')
            .set('Cookie', `user_token=${token}`);
        expect(res.status).toBe(200);
    });

    it('a deactivated account → 401', async () => {
        const { user, token } = await createUser();
        const order = await insertOrder({ customer: { userId: user._id } });
        await User.updateOne({ _id: user._id }, { isActive: false });
        expect((await request(app).get(`/api/orders/${order.id}`).set('Authorization', `Bearer ${token}`)).status).toBe(401);
    });

    it('a token for an account that does not exist → 401', async () => {
        const order = await insertOrder();
        const ghost = generateToken({ userId: '64b000000000000000000001' });
        expect((await request(app).get(`/api/orders/${order.id}`).set('Authorization', `Bearer ${ghost}`)).status).toBe(401);
    });

    it('malformed id (authenticated) → 400', async () => {
        const { token } = await createUser();
        expect((await request(app).get('/api/orders/not-an-id').set('Authorization', `Bearer ${token}`)).status).toBe(400);
    });

    it('the static routes still win over /:id (my-orders, admin/all)', async () => {
        const { token } = await createUser();
        const { token: adminToken } = await createAdmin();
        expect((await request(app).get('/api/orders/my-orders').set('Authorization', `Bearer ${token}`)).status).toBe(200);
        expect((await request(app).get('/api/orders/admin/all').set('Authorization', `Bearer ${adminToken}`)).status).toBe(200);
    });
});
