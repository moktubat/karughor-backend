/**
 * HIGH-05 (transitions), HIGH-06 (inventory), LOW-14 (returns), MED-19
 * (concurrency).
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import Order, { ORDER_STATUSES, ORDER_TRANSITIONS } from '../../src/models/Order.model.js';
import Product from '../../src/models/Product.model.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createProduct, createUser, insertOrder, orderPayload } from '../helpers/factories.js';

useTestDb();

const patch = (token: string, id: string, body: Record<string, unknown>) =>
    request(app).patch(`/api/orders/admin/${id}/status`).set('Authorization', `Bearer ${token}`).send(body);
const stock = async (id: string) => (await Product.findById(id))!.stock;

describe('HIGH-05 status transitions', () => {
    it('every from → to pair: allowed pairs 200, everything else 409 with no change', async () => {
        const { token } = await createAdmin();
        for (const from of ORDER_STATUSES) {
            for (const to of ORDER_STATUSES) {
                const order = await insertOrder({ status: from });
                const res = await patch(token, order.id, { status: to });
                const allowed = ORDER_TRANSITIONS[from].includes(to);
                expect(res.status, `${from} → ${to}`).toBe(allowed ? 200 : 409);
                const after = await Order.findById(order.id);
                expect(after!.status, `${from} → ${to}`).toBe(allowed ? to : from);
                // One status-change entry per successful move (a cancellation also
                // adds a separate "restocked" entry, which is not a status change).
                const changes = after!.statusHistory!.filter((h) => h.status !== 'restocked');
                expect(changes.length, `${from} → ${to} history`).toBe(allowed ? 2 : 1);
            }
        }
    });

    it('cancelled and returned are final', () => {
        expect(ORDER_TRANSITIONS.cancelled).toEqual([]);
        expect(ORDER_TRANSITIONS.returned).toEqual([]);
    });

    it('responses carry allowedTransitions so the UI can show only valid actions', async () => {
        const { token } = await createAdmin();
        const order = await insertOrder({ status: 'shipped' });
        const list = await request(app).get('/api/orders/admin/all').set('Authorization', `Bearer ${token}`);
        expect(list.body.data.orders[0].allowedTransitions).toEqual(['delivered', 'returned']);
        const res = await patch(token, order.id, { status: 'delivered' });
        expect(res.body.data.order.allowedTransitions).toEqual(['returned']);
    });

    it('rejects unknown statuses, bad notes and non-admins', async () => {
        const { token } = await createAdmin();
        const { token: userToken } = await createUser();
        const order = await insertOrder();
        expect((await patch(token, order.id, { status: 'teleported' })).status).toBe(400);
        expect((await patch(token, order.id, { status: 'confirmed', note: 'x'.repeat(501) })).status).toBe(400);
        expect((await patch(userToken, order.id, { status: 'confirmed' })).status).toBe(401);
        expect((await request(app).patch(`/api/orders/admin/${order.id}/status`).send({ status: 'confirmed' })).status).toBe(401);
        expect((await Order.findById(order.id))!.status).toBe('new');
    });
});

describe('HIGH-06 cancellation restocks exactly once', () => {
    it('admin cancel restocks; a second cancel is 409 and restocks nothing', async () => {
        const { token } = await createAdmin();
        const p = await createProduct({ stock: 10 });
        const order = await insertOrder({ product: p });
        expect((await patch(token, order.id, { status: 'cancelled' })).status).toBe(200);
        expect((await patch(token, order.id, { status: 'cancelled' })).status).toBe(409);
        expect(await stock(p.id)).toBe(11);
        const o = await Order.findById(order.id);
        expect(o!.stockRestored).toBe(true);
        expect(o!.statusHistory!.filter((h) => h.status === 'cancelled')).toHaveLength(1);
    });

    it('10 simultaneous admin cancels → one succeeds, stock restored once', async () => {
        const { token } = await createAdmin();
        const p = await createProduct({ stock: 10 });
        const order = await insertOrder({ product: p });
        const results = await Promise.all(Array.from({ length: 10 }, () => patch(token, order.id, { status: 'cancelled' })));
        expect(results.filter((r) => r.status === 200)).toHaveLength(1);
        expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
        expect(await stock(p.id)).toBe(11);
    });

    it('customer and admin cancelling at the same time → restocked once', async () => {
        const { token: adminToken } = await createAdmin();
        const { user, token } = await createUser();
        const p = await createProduct({ stock: 10 });
        const order = await insertOrder({ product: p, customer: { userId: user._id } });
        const [a, b] = await Promise.all([
            request(app).patch(`/api/orders/${order.id}/cancel`).set('Authorization', `Bearer ${token}`),
            patch(adminToken, order.id, { status: 'cancelled' }),
        ]);
        expect([a.status, b.status].filter((s) => s === 200)).toHaveLength(1);
        expect(await stock(p.id)).toBe(11);
    });

    it('a customer cancelling twice: second 400, stock restored once', async () => {
        const { user, token } = await createUser();
        const p = await createProduct({ stock: 2 });
        const order = await insertOrder({ product: p, customer: { userId: user._id } });
        expect((await request(app).patch(`/api/orders/${order.id}/cancel`).set('Authorization', `Bearer ${token}`)).status).toBe(200);
        expect((await request(app).patch(`/api/orders/${order.id}/cancel`).set('Authorization', `Bearer ${token}`)).status).toBe(400);
        expect(await stock(p.id)).toBe(3);
    });

    it('cancelling an order whose product was deleted succeeds and records it', async () => {
        const { token } = await createAdmin();
        const p = await createProduct();
        const order = await insertOrder({ product: p });
        await Product.deleteOne({ _id: p._id });
        expect((await patch(token, order.id, { status: 'cancelled' })).status).toBe(200);
        const o = await Order.findById(order.id);
        expect(o!.statusHistory!.at(-1)!.note).toMatch(/not restocked \(product deleted\)/);
    });
});

describe('LOW-14 returns: the admin decides, restock at most once', () => {
    it('return without restock leaves stock alone (current admin page behaviour)', async () => {
        const { token } = await createAdmin();
        const p = await createProduct({ stock: 5 });
        const order = await insertOrder({ product: p, status: 'delivered' });
        expect((await patch(token, order.id, { status: 'returned' })).status).toBe(200);
        expect(await stock(p.id)).toBe(5);
        expect((await Order.findById(order.id))!.stockRestored).toBe(false);
    });

    it('return with restock: true restores stock once', async () => {
        const { token } = await createAdmin();
        const p = await createProduct({ stock: 5 });
        const order = await insertOrder({ product: p, status: 'shipped' });
        const res = await patch(token, order.id, { status: 'returned', restock: true });
        expect(res.status).toBe(200);
        expect(res.body.data.order.returnedAt).toBeTruthy();
        expect(await stock(p.id)).toBe(6);
        // the later restock endpoint refuses: already restored
        const again = await request(app).post(`/api/orders/admin/${order.id}/restock`).set('Authorization', `Bearer ${token}`).send({});
        expect(again.status).toBe(409);
        expect(await stock(p.id)).toBe(6);
    });

    it('restock later via POST /admin/:id/restock: once; 409 after; 409 for non-returned orders', async () => {
        const { token } = await createAdmin();
        const p = await createProduct({ stock: 5 });
        const order = await insertOrder({ product: p, status: 'delivered' });
        await patch(token, order.id, { status: 'returned' });
        const post = () => request(app).post(`/api/orders/admin/${order.id}/restock`).set('Authorization', `Bearer ${token}`).send({ note: 'checked, resellable' });
        const results = await Promise.all([post(), post(), post()]);
        expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
        expect(await stock(p.id)).toBe(6);

        const active = await insertOrder({ status: 'shipped' });
        expect((await request(app).post(`/api/orders/admin/${active.id}/restock`).set('Authorization', `Bearer ${token}`).send({})).status).toBe(409);
    });

    it('restock is only accepted together with "returned", and only from admins', async () => {
        const { token } = await createAdmin();
        const { token: userToken } = await createUser();
        const order = await insertOrder();
        expect((await patch(token, order.id, { status: 'confirmed', restock: true })).status).toBe(400);
        const returned = await insertOrder({ status: 'returned' });
        expect((await request(app).post(`/api/orders/admin/${returned.id}/restock`).set('Authorization', `Bearer ${userToken}`).send({})).status).toBe(401);
    });
});

describe('HIGH-06 / MED-19 checkout inventory', () => {
    it('simultaneous checkouts: 10 buyers, stock 5 → exactly 5 orders, stock 0, no 500s', async () => {
        const p = await createProduct({ stock: 5 });
        const results = await Promise.all(
            Array.from({ length: 10 }, () => request(app).post('/api/orders/guest').send(orderPayload([{ productId: p.id, quantity: 1 }]))),
        );
        const codes = results.map((r) => r.status);
        expect(codes.filter((c) => c === 201)).toHaveLength(5);
        expect(codes.filter((c) => c === 400)).toHaveLength(5);
        expect(codes).not.toContain(500);
        expect(await stock(p.id)).toBe(0);
        expect(await Order.countDocuments()).toBe(5);
        const numbers = (await Order.find()).map((o) => o.orderNumber);
        expect(new Set(numbers).size).toBe(5);
    });

    it('simultaneous multi-item checkouts never oversell either product', async () => {
        const a = await createProduct({ stock: 3 });
        const b = await createProduct({ stock: 3 });
        const results = await Promise.all(
            Array.from({ length: 8 }, (_, i) =>
                request(app).post('/api/orders/guest').send(orderPayload(i % 2
                    ? [{ productId: a.id, quantity: 1 }, { productId: b.id, quantity: 1 }]
                    : [{ productId: b.id, quantity: 1 }, { productId: a.id, quantity: 1 }])),
            ),
        );
        expect(results.map((r) => r.status)).not.toContain(500);
        expect(results.filter((r) => r.status === 201)).toHaveLength(3);
        expect(await stock(a.id)).toBe(0);
        expect(await stock(b.id)).toBe(0);
    });

    it('insufficient stock → 400, nothing reserved (all-or-nothing)', async () => {
        const a = await createProduct({ stock: 5 });
        const b = await createProduct({ stock: 1 });
        const res = await request(app).post('/api/orders/guest').send(orderPayload([{ productId: a.id, quantity: 2 }, { productId: b.id, quantity: 2 }]));
        expect(res.status).toBe(400);
        expect(res.body.error.message).toMatch(/Insufficient stock/);
        expect(await stock(a.id)).toBe(5);
        expect(await stock(b.id)).toBe(1);
    });

    it('the same product twice in one cart is checked as the combined quantity', async () => {
        const p = await createProduct({ stock: 3 });
        const res = await request(app).post('/api/orders/guest').send(orderPayload([{ productId: p.id, quantity: 2 }, { productId: p.id, quantity: 2 }]));
        expect(res.status).toBe(400);
        expect(await stock(p.id)).toBe(3);
        const ok = await request(app).post('/api/orders/guest').send(orderPayload([{ productId: p.id, quantity: 1 }, { productId: p.id, quantity: 2 }]));
        expect(ok.status).toBe(201);
        expect(ok.body.data.order.items).toHaveLength(1);
        expect(ok.body.data.order.items[0].quantity).toBe(3);
        expect(await stock(p.id)).toBe(0);
    });

    it('hidden product → 400 "no longer available"; a logged-in checkout too', async () => {
        const { token } = await createUser();
        const p = await createProduct({ isActive: false });
        const res = await request(app).post('/api/orders').set('Authorization', `Bearer ${token}`).send(orderPayload([{ productId: p.id, quantity: 1 }]));
        expect(res.status).toBe(400);
        expect(res.body.error.message).toMatch(/no longer available/);
    });

    it('existing order history still loads (orders created before these fields existed)', async () => {
        const { user, token } = await createUser();
        const order = await insertOrder({ customer: { userId: user._id }, status: 'delivered' });
        await Order.collection.updateOne({ _id: order._id }, { $unset: { stockRestored: '' } });
        const res = await request(app).get('/api/orders/my-orders').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.data.orders[0]).toMatchObject({ status: 'delivered', allowedTransitions: ['returned'] });
    });
});
