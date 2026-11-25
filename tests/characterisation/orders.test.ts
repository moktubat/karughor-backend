/**
 * Characterisation tests: orders (QA-01).
 *
 * These pin down how the order API behaves TODAY, including known defects.
 * Tests named "KNOWN DEFECT <ID>" assert the current (wrong) behaviour on
 * purpose; the fix for that ID must flip the assertion in the same change, so
 * every behaviour change is visible in review.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../../src/app.js';
import Product from '../../src/models/Product.model.js';
import Order from '../../src/models/Order.model.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createProduct, createSettings, createUser, insertOrder, orderPayload } from '../helpers/factories.js';

useTestDb();

describe('POST /api/orders/guest — checkout', () => {
    it('creates an order, prices it from the DB, adds delivery charge and decrements stock', async () => {
        await createSettings({ insideDhakaCharge: 80 });
        const p = await createProduct({ price: 500, stock: 5 });

        const res = await request(app)
            .post('/api/orders/guest')
            .send(orderPayload([{ productId: p.id, quantity: 2 }]));

        expect(res.status).toBe(201);
        const order = res.body.data.order;
        expect(order.orderNumber).toMatch(/^ORD-\d{5}$/);
        expect(order.subtotal).toBe(1000);
        expect(order.deliveryCharge).toBe(80);
        expect(order.total).toBe(1080);
        expect(order.status).toBe('new');
        expect(order.customer.userId ?? null).toBeNull();
        expect((await Product.findById(p.id))!.stock).toBe(3);
    });

    it('uses default delivery charges (70 / 120) when no settings document exists', async () => {
        const p = await createProduct({ price: 100 });
        const res = await request(app)
            .post('/api/orders/guest')
            .send(orderPayload([{ productId: p.id, quantity: 1 }], {
                address: { street: 's', area: 'a', city: 'c', deliveryLocation: 'outside_dhaka' },
            }));
        expect(res.status).toBe(201);
        expect(res.body.data.order.deliveryCharge).toBe(120);
    });

    it('issues sequential order numbers', async () => {
        const p = await createProduct({ stock: 10 });
        const a = await request(app).post('/api/orders/guest').send(orderPayload([{ productId: p.id, quantity: 1 }]));
        const b = await request(app).post('/api/orders/guest').send(orderPayload([{ productId: p.id, quantity: 1 }]));
        const na = Number(a.body.data.order.orderNumber.slice(4));
        const nb = Number(b.body.data.order.orderNumber.slice(4));
        expect(nb).toBe(na + 1);
    });

    it('rejects insufficient stock with 400 and rolls back (no stock change, no order)', async () => {
        const p1 = await createProduct({ stock: 5 });
        const p2 = await createProduct({ stock: 1 });
        const res = await request(app)
            .post('/api/orders/guest')
            .send(orderPayload([{ productId: p1.id, quantity: 2 }, { productId: p2.id, quantity: 2 }]));
        expect(res.status).toBe(400);
        expect((await Product.findById(p1.id))!.stock).toBe(5);
        expect(await Order.countDocuments()).toBe(0);
    });

    it('rejects an unknown product with 404', async () => {
        const res = await request(app)
            .post('/api/orders/guest')
            .send(orderPayload([{ productId: new mongoose.Types.ObjectId().toString(), quantity: 1 }]));
        expect(res.status).toBe(404);
    });

    it('rejects an invalid body with 400 and field details', async () => {
        const res = await request(app).post('/api/orders/guest').send({ customer: {}, items: [] });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(Array.isArray(res.body.error.details)).toBe(true);
    });

    // Was "KNOWN DEFECT HIGH-06: a hidden (inactive) product can still be ordered by ID" — fixed in HIGH-06.
    it('refuses a hidden (inactive) product with 400 and leaves its stock alone', async () => {
        const p = await createProduct({ isActive: false, stock: 3 });
        const res = await request(app).post('/api/orders/guest').send(orderPayload([{ productId: p.id, quantity: 1 }]));
        expect(res.status).toBe(400);
        expect((await Product.findById(p.id))!.stock).toBe(3);
    });
});

describe('POST /api/orders — logged-in checkout', () => {
    it('requires authentication', async () => {
        const p = await createProduct();
        const res = await request(app).post('/api/orders').send(orderPayload([{ productId: p.id, quantity: 1 }]));
        expect(res.status).toBe(401);
    });

    it('attaches the logged-in user id to the order', async () => {
        const { user, token } = await createUser();
        const p = await createProduct();
        const res = await request(app)
            .post('/api/orders')
            .set('Authorization', `Bearer ${token}`)
            .send(orderPayload([{ productId: p.id, quantity: 1 }]));
        expect(res.status).toBe(201);
        expect(res.body.data.order.customer.userId).toBe(user.id);
    });
});

describe('GET /api/orders/:id', () => {
    // Was "KNOWN DEFECT CRIT-01: anyone without a token can read full order details" — fixed in CRIT-01.
    it('requires authentication (no PII without a token)', async () => {
        const order = await insertOrder({ customer: { email: 'someone@example.test' } });
        const res = await request(app).get(`/api/orders/${order.id}`);
        expect(res.status).toBe(401);
        expect(res.body.data).toBeUndefined();
    });
});

describe('GET /api/orders/my-orders', () => {
    it('returns the user’s own orders', async () => {
        const { user, token } = await createUser();
        await insertOrder({ customer: { userId: user._id, phone: user.phone } });
        await insertOrder(); // someone else's
        const res = await request(app).get('/api/orders/my-orders').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.data.orders).toHaveLength(1);
        expect(res.body.data.pagination.total).toBe(1);
    });

    // Was "KNOWN DEFECT CRIT-02: also returns guest orders that merely share the phone" — fixed in CRIT-02.
    it('does not return guest orders that merely share the user’s phone', async () => {
        const { user, token } = await createUser();
        await insertOrder({ customer: { phone: user.phone } }); // guest order, no userId
        const res = await request(app).get('/api/orders/my-orders').set('Authorization', `Bearer ${token}`);
        expect(res.body.data.orders).toHaveLength(0);
    });
});

describe('PATCH /api/orders/:id/cancel — customer cancel', () => {
    it('cancels a new order within 60 minutes and restocks', async () => {
        const { user, token } = await createUser();
        const p = await createProduct({ stock: 4 });
        const order = await insertOrder({ product: p, customer: { userId: user._id } });
        const res = await request(app).patch(`/api/orders/${order.id}/cancel`).set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.data.order.status).toBe('cancelled');
        expect((await Product.findById(p.id))!.stock).toBe(5);
    });

    it('refuses after the 60-minute window', async () => {
        const { user, token } = await createUser();
        const order = await insertOrder({ customer: { userId: user._id }, createdAt: new Date(Date.now() - 61 * 60 * 1000) });
        const res = await request(app).patch(`/api/orders/${order.id}/cancel`).set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(400);
    });

    it('refuses for a shipped order', async () => {
        const { user, token } = await createUser();
        const order = await insertOrder({ customer: { userId: user._id }, status: 'shipped' });
        const res = await request(app).patch(`/api/orders/${order.id}/cancel`).set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(400);
    });

    // Was 403; CRIT-02 returns the same 404 as a missing order.
    it('refuses another user’s order with 404', async () => {
        const { token } = await createUser();
        const order = await insertOrder();
        const res = await request(app).patch(`/api/orders/${order.id}/cancel`).set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(404);
    });

    // Was "KNOWN DEFECT CRIT-02: allows cancelling a guest order that shares the phone" — fixed in CRIT-02.
    it('refuses to cancel a guest order that merely shares the user’s phone (404)', async () => {
        const { user, token } = await createUser();
        const order = await insertOrder({ customer: { phone: user.phone } });
        const res = await request(app).patch(`/api/orders/${order.id}/cancel`).set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(404);
    });
});

describe('Admin order management', () => {
    it('lists all orders for an admin and rejects non-admins', async () => {
        const { token } = await createAdmin();
        const { token: userToken } = await createUser();
        await insertOrder();
        const ok = await request(app).get('/api/orders/admin/all').set('Authorization', `Bearer ${token}`);
        expect(ok.status).toBe(200);
        expect(ok.body.data.orders).toHaveLength(1);
        const denied = await request(app).get('/api/orders/admin/all').set('Authorization', `Bearer ${userToken}`);
        expect(denied.status).toBe(401);
    });

    // HIGH-05: an order now walks new → confirmed → shipped → delivered (it used
    // to jump straight to delivered).
    it('updates status and sets timestamps (delivered → payment collected)', async () => {
        const { token } = await createAdmin();
        const order = await insertOrder();
        let res;
        for (const status of ['confirmed', 'shipped', 'delivered']) {
            res = await request(app)
                .patch(`/api/orders/${order.id}/status`)
                .set('Authorization', `Bearer ${token}`)
                .send({ status });
            expect(res.status, status).toBe(200);
        }
        expect(res!.body.data.order.paymentStatus).toBe('collected');
        expect(res!.body.data.order.deliveredAt).toBeTruthy();
        expect(res!.body.data.order.confirmedAt).toBeTruthy();
        expect(res!.body.data.order.shippedAt).toBeTruthy();
    });

    // Was "KNOWN DEFECT HIGH-05: any transition is allowed (delivered → new)" — fixed in HIGH-05.
    it('refuses an invalid transition (delivered → new) with 409', async () => {
        const { token } = await createAdmin();
        const order = await insertOrder({ status: 'delivered' });
        const res = await request(app)
            .patch(`/api/orders/admin/${order.id}/status`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'new' });
        expect(res.status).toBe(409);
    });

    // Was "KNOWN DEFECT HIGH-06: cancelling twice restocks twice" — fixed in HIGH-06.
    it('cancelling twice restocks once (second attempt 409)', async () => {
        const { token } = await createAdmin();
        const p = await createProduct({ stock: 10 });
        const order = await insertOrder({ product: p });
        const codes = [];
        for (let i = 0; i < 2; i++) {
            const r = await request(app)
                .patch(`/api/orders/${order.id}/status`)
                .set('Authorization', `Bearer ${token}`)
                .send({ status: 'cancelled' });
            codes.push(r.status);
        }
        expect(codes).toEqual([200, 409]);
        expect((await Product.findById(p.id))!.stock).toBe(11);
    });
});
