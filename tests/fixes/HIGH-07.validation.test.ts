/**
 * HIGH-07 — validate() now replaces req.body with the parsed (stripped) data,
 * and the order / product / settings writes only accept whitelisted fields.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../../src/app.js';
import Order from '../../src/models/Order.model.js';
import Product from '../../src/models/Product.model.js';
import Settings from '../../src/models/Settings.model.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createProduct, createUser, orderPayload } from '../helpers/factories.js';

useTestDb();

const png = Buffer.from('89504e470d0a1a0a', 'hex');

describe('Orders: mass assignment', () => {
    it('ignores a client-supplied customer.userId on a guest order', async () => {
        const { user: victim } = await createUser();
        const p = await createProduct();
        const body = orderPayload([{ productId: p.id, quantity: 1 }]);
        (body.customer as any).userId = victim.id;

        const res = await request(app).post('/api/orders/guest').send(body);

        expect(res.status).toBe(201);
        const stored = await Order.findById(res.body.data.order._id);
        expect(stored!.customer.userId ?? null).toBeNull();
    });

    it('a logged-in user cannot attach the order to another account', async () => {
        const { user: me, token } = await createUser();
        const { user: other } = await createUser();
        const p = await createProduct();
        const body = orderPayload([{ productId: p.id, quantity: 1 }]);
        (body.customer as any).userId = other.id;

        const res = await request(app).post('/api/orders').set('Authorization', `Bearer ${token}`).send(body);

        expect(res.status).toBe(201);
        expect(res.body.data.order.customer.userId).toBe(me.id);
    });

    it('drops unknown top-level fields (e.g. status, total, discount)', async () => {
        const p = await createProduct({ price: 100 });
        const body: any = { ...orderPayload([{ productId: p.id, quantity: 1 }]), status: 'delivered', total: 1, discount: 99 };
        const res = await request(app).post('/api/orders/guest').send(body);
        expect(res.status).toBe(201);
        expect(res.body.data.order).toMatchObject({ status: 'new', total: 170, discount: 0 });
    });

    it('rejects a malformed product id and a fractional quantity with 400 (not 500)', async () => {
        const bad = await request(app).post('/api/orders/guest').send(orderPayload([{ productId: 'abc', quantity: 1 }]));
        expect(bad.status).toBe(400);
        const p = await createProduct();
        const frac = await request(app).post('/api/orders/guest').send(orderPayload([{ productId: p.id, quantity: 1.5 }]));
        expect(frac.status).toBe(400);
        expect((await Product.findById(p.id))!.stock).toBe(10);
    });

    it('still accepts exactly what the checkout page sends (empty email, empty notes)', async () => {
        const p = await createProduct();
        const res = await request(app)
            .post('/api/orders/guest')
            .send(orderPayload([{ productId: p.id, quantity: 2 }], { email: '' }));
        expect(res.status).toBe(201);
    });

    it('validation does not crash on a non-object body', async () => {
        const res = await request(app).post('/api/orders/guest').set('Content-Type', 'application/json').send('[]');
        expect(res.status).toBe(400);
    });
});

describe('Products: multipart fields are validated after upload', () => {
    it('strips unknown fields and ignores client-supplied images on create', async () => {
        const { token } = await createAdmin();
        const forcedId = new mongoose.Types.ObjectId().toString();
        const res = await request(app)
            .post('/api/products')
            .set('Authorization', `Bearer ${token}`)
            .field('name', 'Lamp').field('category', 'Lighting').field('price', '1500').field('stock', '7').field('description', 'A lamp')
            .field('_id', forcedId)
            .field('images', 'https://evil.example/x.jpg')
            .field('notAField', 'x')
            .attach('images', png, { filename: 'lamp.png', contentType: 'image/png' });
        expect(res.status).toBe(201);
        expect(res.body.data.product._id).not.toBe(forcedId);
        expect(res.body.data.product.images).toHaveLength(1);
        expect(res.body.data.product.images[0]).toMatch(/^https:\/\/res\.cloudinary\.com\//);
        const raw = await Product.collection.findOne({ _id: new mongoose.Types.ObjectId(res.body.data.product._id) });
        expect(raw).not.toHaveProperty('notAField');
    });

    it('rejects a negative or non-numeric stock with 400', async () => {
        const { token } = await createAdmin();
        for (const stock of ['-1', 'abc', '2.5']) {
            const res = await request(app)
                .post('/api/products')
                .set('Authorization', `Bearer ${token}`)
                .field('name', 'Lamp').field('category', 'L').field('price', '1').field('stock', stock).field('description', 'd')
                .attach('images', png, { filename: 'lamp.png', contentType: 'image/png' });
            expect(res.status, `stock=${stock}`).toBe(400);
        }
    });

    it('accepts an empty originalPrice and treats it as "none"', async () => {
        const { token } = await createAdmin();
        const res = await request(app)
            .post('/api/products')
            .set('Authorization', `Bearer ${token}`)
            .field('name', 'Lamp').field('category', 'L').field('price', '10').field('stock', '1').field('description', 'd')
            .field('originalPrice', '')
            .attach('images', png, { filename: 'lamp.png', contentType: 'image/png' });
        expect(res.status).toBe(201);
        expect(res.body.data.product.originalPrice).toBeUndefined();
    });

    it('update keeps existingImages working and strips unknown fields', async () => {
        const { token } = await createAdmin();
        const p = await createProduct();
        const res = await request(app)
            .put(`/api/products/${p.id}`)
            .set('Authorization', `Bearer ${token}`)
            .field('name', 'Renamed')
            .field('existingImages', JSON.stringify(p.images))
            .field('createdAt', '2000-01-01T00:00:00.000Z');
        expect(res.status).toBe(200);
        expect(res.body.data.product.images).toEqual(p.images);
        expect(new Date(res.body.data.product.createdAt).getFullYear()).not.toBe(2000);
    });
});

describe('Settings: strict ranges, extra keys stripped', () => {
    it('rejects out-of-range values with 400 and leaves settings unchanged', async () => {
        const { token } = await createAdmin();
        await Settings.create({});
        for (const body of [{ taxPercentage: -5 }, { taxPercentage: 101 }, { insideDhakaCharge: -1 }, { autoCancelHours: 0 }, { maxCodAmount: -1 }, { codEnabled: 'yes' }]) {
            const res = await request(app).put('/api/settings').set('Authorization', `Bearer ${token}`).send(body);
            expect(res.status, JSON.stringify(body)).toBe(400);
        }
        expect((await Settings.findOne())!.taxPercentage).toBe(0);
    });

    it('accepts the whole document the admin page round-trips, ignoring _id / timestamps / updatedBy', async () => {
        const { admin, token } = await createAdmin();
        const current = (await request(app).get('/api/settings').set('Authorization', `Bearer ${token}`)).body.data.settings;
        const res = await request(app)
            .put('/api/settings')
            .set('Authorization', `Bearer ${token}`)
            .send({ ...current, outsideDhakaCharge: 150, updatedBy: new mongoose.Types.ObjectId().toString(), createdAt: '2000-01-01' });
        expect(res.status).toBe(200);
        expect(res.body.data.settings.outsideDhakaCharge).toBe(150);
        expect(res.body.data.settings.updatedBy).toBe(admin.id);
        expect(res.body.data.settings._id).toBe(current._id);
    });
});
