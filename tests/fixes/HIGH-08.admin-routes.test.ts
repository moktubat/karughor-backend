/**
 * HIGH-08: the admin low-stock and admin-categories endpoints are reachable,
 * admin-only, and never captured by the '/:id' / '/:slug' parameter routes.
 * Product id routes reject malformed ids with 400 before touching the DB.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import Category from '../../src/models/Category.model.js';
import Product from '../../src/models/Product.model.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createProduct, createUser } from '../helpers/factories.js';

useTestDb();

describe('HIGH-08 GET /products/admin/low-stock', () => {
    it('admin gets every product at or below its own threshold, including out of stock', async () => {
        const { token } = await createAdmin();
        await createProduct({ name: 'Out', stock: 0, lowStockThreshold: 5 });
        await createProduct({ name: 'Low', stock: 3, lowStockThreshold: 5 });
        await createProduct({ name: 'Edge', stock: 20, lowStockThreshold: 20 });
        await createProduct({ name: 'Fine', stock: 6, lowStockThreshold: 5 });
        await createProduct({ name: 'Hidden low', stock: 1, lowStockThreshold: 5, isActive: false });

        const res = await request(app).get('/api/products/admin/low-stock').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        const names = res.body.data.products.map((p: any) => p.name);
        expect(names).toEqual(['Out', 'Hidden low', 'Low', 'Edge']); // sorted by stock ascending
        const byName = Object.fromEntries(res.body.data.products.map((p: any) => [p.name, p]));
        expect(byName.Out).toMatchObject({ isOutOfStock: true, isLowStock: false });
        expect(byName.Low).toMatchObject({ isOutOfStock: false, isLowStock: true });
    });

    it('is admin-only: 401 without a token and with a customer token', async () => {
        const { token: userToken } = await createUser();
        expect((await request(app).get('/api/products/admin/low-stock')).status).toBe(401);
        expect((await request(app).get('/api/products/admin/low-stock').set('Authorization', `Bearer ${userToken}`)).status).toBe(401);
    });

    it('the dashboard low-stock count keeps its meaning (in stock and low only)', async () => {
        const { token } = await createAdmin();
        await createProduct({ stock: 0, lowStockThreshold: 5 });
        await createProduct({ stock: 2, lowStockThreshold: 5 });
        const res = await request(app).get('/api/admin/dashboard/stats').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.data.stats.lowStockProducts).toBe(1);
    });
});

describe('HIGH-08 GET /categories/admin/all', () => {
    it('admin gets active and inactive categories', async () => {
        const { token } = await createAdmin();
        await Category.create({ name: 'Visible Cat', slug: 'visible-cat', isActive: true });
        await Category.create({ name: 'Hidden Cat', slug: 'hidden-cat', isActive: false });
        const res = await request(app).get('/api/categories/admin/all').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.data.categories.map((c: any) => c.slug).sort()).toEqual(['hidden-cat', 'visible-cat']);
    });

    it('is admin-only and the public slug route still works', async () => {
        const { token: userToken } = await createUser();
        expect((await request(app).get('/api/categories/admin/all')).status).toBe(401);
        expect((await request(app).get('/api/categories/admin/all').set('Authorization', `Bearer ${userToken}`)).status).toBe(401);
        await Category.create({ name: 'Public Cat', slug: 'public-cat', isActive: true });
        expect((await request(app).get('/api/categories/public-cat')).status).toBe(200);
        expect((await request(app).get('/api/categories/admin')).status).toBe(404);
    });
});

describe('HIGH-08 product id validation', () => {
    it('malformed ids get 400 "Invalid ID" on every product id route', async () => {
        const { token } = await createAdmin();
        const auth = { Authorization: `Bearer ${token}` };
        const cases = [
            request(app).get('/api/products/not-an-id'),
            request(app).get('/api/products/admin'),
            request(app).put('/api/products/123').set(auth).field('name', 'x'),
            request(app).delete('/api/products/zzzzzzzzzzzzzzzzzzzzzzzz').set(auth),
            request(app).patch('/api/products/abc/toggle').set(auth),
        ];
        for (const res of await Promise.all(cases)) {
            expect(res.status).toBe(400);
            expect(res.body.error.message).toBe('Invalid ID');
        }
    });

    it('admin routes check auth before the id, so anonymous callers get 401', async () => {
        expect((await request(app).delete('/api/products/not-an-id')).status).toBe(401);
        expect((await request(app).patch('/api/products/not-an-id/toggle')).status).toBe(401);
    });

    it('valid ids behave as before', async () => {
        const { token } = await createAdmin();
        const p = await createProduct();
        expect((await request(app).get(`/api/products/${p._id}`)).status).toBe(200);
        const toggled = await request(app).patch(`/api/products/${p._id}/toggle`).set('Authorization', `Bearer ${token}`);
        expect(toggled.status).toBe(200);
        expect((await Product.findById(p._id))!.isActive).toBe(false);
        expect((await request(app).get('/api/products/0123456789abcdef01234567')).status).toBe(404);
    });
});
