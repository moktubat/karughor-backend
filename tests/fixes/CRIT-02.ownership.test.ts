/**
 * CRIT-02 — order ownership is the account id only; a matching (unverified)
 * phone number no longer grants access to guest orders.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import Order from '../../src/models/Order.model.js';
import Product from '../../src/models/Product.model.js';
import { useTestDb } from '../helpers/db.js';
import { createProduct, createUser, insertOrder } from '../helpers/factories.js';

useTestDb();

describe('CRIT-02 ownership by userId only', () => {
    it('my-orders lists own orders only — not guest orders with the same phone, nor other accounts', async () => {
        const { user, token } = await createUser();
        const { user: other } = await createUser();
        const mine = await insertOrder({ customer: { userId: user._id, phone: user.phone } });
        await insertOrder({ customer: { phone: user.phone } }); // guest, same phone
        await insertOrder({ customer: { userId: other._id, phone: user.phone } }); // other account, same phone

        const res = await request(app).get('/api/orders/my-orders').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.data.orders.map((o: any) => o._id)).toEqual([mine.id]);
        expect(res.body.data.pagination.total).toBe(1);
    });

    it('cannot cancel a guest order that shares the phone: 404, order and stock untouched', async () => {
        const { user, token } = await createUser();
        const p = await createProduct({ stock: 5 });
        const guest = await insertOrder({ product: p, customer: { phone: user.phone } });

        const res = await request(app).patch(`/api/orders/${guest.id}/cancel`).set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(404);
        expect((await Order.findById(guest.id))!.status).toBe('new');
        expect((await Product.findById(p.id))!.stock).toBe(5);
    });

    it('cannot cancel another account’s order: same 404 as a missing order', async () => {
        const { token } = await createUser();
        const { user: other } = await createUser();
        const theirs = await insertOrder({ customer: { userId: other._id } });
        const a = await request(app).patch(`/api/orders/${theirs.id}/cancel`).set('Authorization', `Bearer ${token}`);
        const b = await request(app).patch('/api/orders/64b000000000000000000000/cancel').set('Authorization', `Bearer ${token}`);
        expect(a.status).toBe(404);
        expect(a.body).toEqual(b.body);
    });

    it('can still cancel own orders', async () => {
        const { user, token } = await createUser();
        const order = await insertOrder({ customer: { userId: user._id } });
        const res = await request(app).patch(`/api/orders/${order.id}/cancel`).set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
    });

    it('orders placed while logged in are linked and listed (end-to-end through checkout)', async () => {
        const { token } = await createUser();
        const p = await createProduct();
        await request(app)
            .post('/api/orders')
            .set('Authorization', `Bearer ${token}`)
            .send({
                customer: { name: 'N', phone: '01900000099', address: { street: 's', area: 'a', city: 'c', deliveryLocation: 'inside_dhaka' } },
                items: [{ productId: p.id, quantity: 1 }],
            });
        const res = await request(app).get('/api/orders/my-orders').set('Authorization', `Bearer ${token}`);
        expect(res.body.data.orders).toHaveLength(1);
    });
});
