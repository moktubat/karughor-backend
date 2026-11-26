/**
 * Characterisation tests: products and settings (QA-01). See orders.test.ts
 * for the "KNOWN DEFECT" convention.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import Product from '../../src/models/Product.model.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createProduct } from '../helpers/factories.js';

useTestDb();

const png = Buffer.from('89504e470d0a1a0a', 'hex');

describe('GET /api/products', () => {
    it('lists only active products, newest first, with pagination', async () => {
        await createProduct({ name: 'Visible' });
        await createProduct({ name: 'Hidden', isActive: false });
        const res = await request(app).get('/api/products');
        expect(res.status).toBe(200);
        expect(res.body.data.products.map((p: any) => p.name)).toEqual(['Visible']);
        expect(res.body.data.pagination).toMatchObject({ page: 1, limit: 12, total: 1 });
    });

    // Was "KNOWN DEFECT HIGH-13: ?admin=1 shows hidden products to anyone" — fixed in HIGH-13.
    it('ignores ?admin=1: hidden products stay hidden', async () => {
        await createProduct({ name: 'Hidden', isActive: false });
        const res = await request(app).get('/api/products?admin=1');
        expect(res.status).toBe(200);
        expect(res.body.data.products).toHaveLength(0);
    });

    it('returns a product by id and 404 for an unknown id', async () => {
        const p = await createProduct();
        expect((await request(app).get(`/api/products/${p.id}`)).status).toBe(200);
        expect((await request(app).get('/api/products/64b000000000000000000000')).status).toBe(404);
    });
});

describe('Admin product create / update', () => {
    it('creates a product from multipart form data with an uploaded image', async () => {
        const { token } = await createAdmin();
        const res = await request(app)
            .post('/api/products')
            .set('Authorization', `Bearer ${token}`)
            .field('name', 'Lamp')
            .field('category', 'Lighting')
            .field('price', '1500')
            .field('stock', '7')
            .field('description', 'A lamp')
            .attach('images', png, { filename: 'lamp.png', contentType: 'image/png' });
        expect(res.status).toBe(201);
        expect(res.body.data.product).toMatchObject({ name: 'Lamp', price: 1500, stock: 7, isActive: true });
        expect(res.body.data.product.images[0]).toMatch(/^https:\/\/res\.cloudinary\.com\//);
    });

    it('requires at least one image on create', async () => {
        const { token } = await createAdmin();
        const res = await request(app)
            .post('/api/products')
            .set('Authorization', `Bearer ${token}`)
            .field('name', 'Lamp').field('category', 'Lighting').field('price', '1').field('stock', '1').field('description', 'd');
        expect(res.status).toBe(400);
    });

    it('updates text fields and keeps existing images sent as JSON', async () => {
        const { token } = await createAdmin();
        const p = await createProduct();
        const res = await request(app)
            .put(`/api/products/${p.id}`)
            .set('Authorization', `Bearer ${token}`)
            .field('name', 'Renamed')
            .field('price', '2000')
            .field('stock', '3')
            .field('existingImages', JSON.stringify(p.images));
        expect(res.status).toBe(200);
        expect(res.body.data.product).toMatchObject({ name: 'Renamed', price: 2000, stock: 3 });
        expect(res.body.data.product.images).toEqual(p.images);
    });

    it('rejects product writes without an admin token', async () => {
        const p = await createProduct();
        expect((await request(app).put(`/api/products/${p.id}`).field('name', 'x')).status).toBe(401);
        expect((await request(app).delete(`/api/products/${p.id}`)).status).toBe(401);
    });

    it('toggles a product’s visibility', async () => {
        const { token } = await createAdmin();
        const p = await createProduct();
        const res = await request(app).patch(`/api/products/${p.id}/toggle`).set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect((await Product.findById(p.id))!.isActive).toBe(false);
    });
});

describe('Settings', () => {
    it('GET creates and returns defaults when none exist (public)', async () => {
        const res = await request(app).get('/api/settings');
        expect(res.status).toBe(200);
        expect(res.body.data.settings).toMatchObject({ insideDhakaCharge: 70, outsideDhakaCharge: 120, codEnabled: true });
    });

    it('PUT requires an admin and saves the form the admin page sends (whole document round-trip)', async () => {
        const { token } = await createAdmin();
        const current = (await request(app).get('/api/settings').set('Authorization', `Bearer ${token}`)).body.data.settings;
        expect((await request(app).put('/api/settings').send({ ...current, insideDhakaCharge: 60 })).status).toBe(401);
        const res = await request(app)
            .put('/api/settings')
            .set('Authorization', `Bearer ${token}`)
            .send({ ...current, insideDhakaCharge: 60 });
        expect(res.status).toBe(200);
        expect(res.body.data.settings.insideDhakaCharge).toBe(60);
    });

    // Was "KNOWN DEFECT HIGH-07: accepts out-of-range values" — fixed in HIGH-07.
    it('rejects out-of-range values (negative tax percentage) with 400', async () => {
        const { token } = await createAdmin();
        const res = await request(app).put('/api/settings').set('Authorization', `Bearer ${token}`).send({ taxPercentage: -5 });
        expect(res.status).toBe(400);
    });
});

describe('Error handling', () => {
    // Were "KNOWN DEFECT MED-06" (500 + internal CastError message / 500 for a
    // bad token) — fixed in MED-06.
    it('a malformed id returns 400 "Invalid ID"', async () => {
        const res = await request(app).get('/api/products/not-an-id');
        expect(res.status).toBe(400);
        expect(res.body.error.message).toBe('Invalid ID');
    });

    it('an invalid token returns 401', async () => {
        const res = await request(app).get('/api/users/profile').set('Authorization', 'Bearer not.a.jwt');
        expect(res.status).toBe(401);
    });

    it('unknown routes return 404', async () => {
        expect((await request(app).get('/api/nope')).status).toBe(404);
    });
});
