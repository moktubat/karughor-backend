/**
 * HIGH-09 (COD enabled / max COD) and HIGH-10 (tax): settings change real checkout behaviour.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import Order from '../../src/models/Order.model.js';
import Product from '../../src/models/Product.model.js';
import Settings from '../../src/models/Settings.model.js';
import { priceOrder } from '../../src/services/pricing.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createProduct, createSettings, createUser, insertOrder, orderPayload } from '../helpers/factories.js';
import { sentMail } from '../setup/testEnv.js';

useTestDb();

const checkout = (productId: string, quantity = 1, customer: Record<string, unknown> = {}) =>
    request(app).post('/api/orders/guest').send(orderPayload([{ productId, quantity }], customer));

describe('HIGH-09 COD disabled = store closed (D-8)', () => {
    it('guest and logged-in checkouts are refused with 409; no stock taken, no order', async () => {
        await createSettings({ codEnabled: false });
        const { token } = await createUser();
        const p = await createProduct({ stock: 5 });
        const guest = await checkout(p.id);
        const member = await request(app).post('/api/orders').set('Authorization', `Bearer ${token}`).send(orderPayload([{ productId: p.id, quantity: 1 }]));
        for (const r of [guest, member]) {
            expect(r.status).toBe(409);
            expect(r.body.error.message).toMatch(/not taking orders/);
        }
        expect((await Product.findById(p.id))!.stock).toBe(5);
        expect(await Order.countDocuments()).toBe(0);
    });

    it('turning COD back on through the admin API reopens the store', async () => {
        await createSettings({ codEnabled: false });
        const { token } = await createAdmin();
        const p = await createProduct();
        expect((await checkout(p.id)).status).toBe(409);
        expect((await request(app).put('/api/settings').set('Authorization', `Bearer ${token}`).send({ codEnabled: true })).status).toBe(200);
        expect((await checkout(p.id)).status).toBe(201);
    });

    it('existing orders are unaffected while the store is closed (admin can still progress them)', async () => {
        await createSettings({ codEnabled: false });
        const { token } = await createAdmin();
        const order = await insertOrder();
        const res = await request(app).patch(`/api/orders/${order.id}/status`).set('Authorization', `Bearer ${token}`).send({ status: 'confirmed' });
        expect(res.status).toBe(200);
    });
});

describe('HIGH-09 maximum COD amount', () => {
    it('total above the maximum → 400 and stock rolled back; at the maximum → accepted', async () => {
        await createSettings({ maxCodAmount: 2070, insideDhakaCharge: 70 });
        const p = await createProduct({ price: 1000, stock: 10 });
        const over = await checkout(p.id, 3); // 3000 + 70
        expect(over.status).toBe(400);
        expect(over.body.error.message).toMatch(/up to ৳2070/);
        expect((await Product.findById(p.id))!.stock).toBe(10);
        const exact = await checkout(p.id, 2); // 2000 + 70 = 2070
        expect(exact.status).toBe(201);
    });

    it('0 means no limit', async () => {
        await createSettings({ maxCodAmount: 0 });
        const p = await createProduct({ price: 1_000_000, stock: 1 });
        expect((await checkout(p.id)).status).toBe(201);
    });

    it('the limit includes tax', async () => {
        await createSettings({ maxCodAmount: 1100, taxPercentage: 5, insideDhakaCharge: 70 });
        const p = await createProduct({ price: 1000 });
        expect((await checkout(p.id)).status).toBe(400); // 1000 + 70 + 50 = 1120
    });
});

describe('HIGH-10 tax', () => {
    it('priceOrder: tax on goods only, rounded to whole taka, clamped to 0–100 %', () => {
        expect(priceOrder({ subtotal: 1000, deliveryCharge: 70, taxPercentage: 5 })).toMatchObject({ tax: 50, total: 1120 });
        expect(priceOrder({ subtotal: 999, deliveryCharge: 120, taxPercentage: 7.5 })).toMatchObject({ tax: 75, total: 1194 }); // 74.925 → 75
        expect(priceOrder({ subtotal: 101, deliveryCharge: 0, taxPercentage: 0.5 })).toMatchObject({ tax: 1 }); // 0.505 → 1
        expect(priceOrder({ subtotal: 100, deliveryCharge: 70 })).toMatchObject({ tax: 0, total: 170 });
        expect(priceOrder({ subtotal: 100, deliveryCharge: 0, taxPercentage: 500 }).taxPercentage).toBe(100);
    });

    it('orders store tax and taxPercentage, and the total includes tax', async () => {
        await createSettings({ taxPercentage: 7.5, outsideDhakaCharge: 120 });
        const p = await createProduct({ price: 333 });
        const res = await checkout(p.id, 3, { address: { street: 's', area: 'a', city: 'c', deliveryLocation: 'outside_dhaka' } });
        expect(res.status).toBe(201);
        expect(res.body.data.order).toMatchObject({ subtotal: 999, deliveryCharge: 120, tax: 75, taxPercentage: 7.5, total: 1194 });
    });

    it('0 % tax keeps totals exactly as before', async () => {
        await createSettings({ taxPercentage: 0 });
        const p = await createProduct({ price: 500 });
        const res = await checkout(p.id, 2);
        expect(res.body.data.order).toMatchObject({ subtotal: 1000, tax: 0, total: 1070 });
    });

    it('the confirmation email and the tracking view show the tax', async () => {
        await createSettings({ taxPercentage: 10 });
        const p = await createProduct({ price: 1000 });
        sentMail.length = 0;
        const res = await checkout(p.id, 1, { email: 'tax@example.test', phone: '01933334444' });
        expect(sentMail.at(-1)!.html).toContain('Tax');
        expect(sentMail.at(-1)!.html).toContain('৳100');
        const t = await request(app).post('/api/orders/track').send({ orderNumber: res.body.data.order.orderNumber, phone: '01933334444' });
        expect(t.body.data.order).toMatchObject({ tax: 100, total: 1170 });
    });

    it('a later tax change does not alter existing orders', async () => {
        const s = await createSettings({ taxPercentage: 5 });
        const p = await createProduct({ price: 1000 });
        const res = await checkout(p.id);
        await Settings.updateOne({ _id: s._id }, { taxPercentage: 15 });
        const stored = await Order.findById(res.body.data.order._id);
        expect(stored).toMatchObject({ tax: 50, total: 1120 });
    });
});

