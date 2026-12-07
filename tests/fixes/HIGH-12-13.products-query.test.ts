/**
 * HIGH-12: admin product list that includes hidden products.
 * HIGH-13: public query hardening (literal search, bounded pages, no ?admin).
 * D-10 (HIGH-13b): hidden products are "not found" to the public by id.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import Product from '../../src/models/Product.model.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createProduct, createUser, insertOrder } from '../helpers/factories.js';

useTestDb();

const many = (n: number, extra: Record<string, unknown> = {}) =>
    Product.insertMany(
        Array.from({ length: n }, (_, i) => ({
            name: `Bulk ${i}`,
            description: 'x',
            category: 'Bulk',
            price: 1,
            stock: 1,
            images: ['https://res.cloudinary.com/test-cloud/image/upload/v1/x.jpg'],
            ...extra,
        }))
    );

describe('HIGH-13 public GET /products', () => {
    it('a catastrophic-backtracking pattern is matched literally and returns fast', async () => {
        await createProduct({ name: 'a'.repeat(40) + '!' });
        const started = Date.now();
        const res = await request(app).get('/api/products').query({ search: '(a+)+$' });
        expect(res.status).toBe(200);
        expect(res.body.data.products).toHaveLength(0);
        expect(Date.now() - started).toBeLessThan(1000);
    });

    it('regex metacharacters are literal: "a.c" does not match "abc"', async () => {
        await createProduct({ name: 'abc' });
        await createProduct({ name: 'Lamp a.c special' });
        const res = await request(app).get('/api/products').query({ search: 'a.c' });
        expect(res.body.data.products.map((p: any) => p.name)).toEqual(['Lamp a.c special']);
    });

    it('ordinary search is unchanged: case-insensitive substring of the name', async () => {
        await createProduct({ name: 'Jute Basket' });
        await createProduct({ name: 'Clay Pot' });
        const res = await request(app).get('/api/products').query({ search: 'basKET' });
        expect(res.body.data.products.map((p: any) => p.name)).toEqual(['Jute Basket']);
    });

    it('over-long or repeated search → 400', async () => {
        expect((await request(app).get('/api/products').query({ search: 'x'.repeat(101) })).status).toBe(400);
        expect((await request(app).get('/api/products?search=a&search=b')).status).toBe(400);
        expect((await request(app).get('/api/products').query({ search: 'x'.repeat(100) })).status).toBe(200);
    });

    it('limit is clamped to 1–100; malformed page/limit fall back to defaults', async () => {
        await many(105);
        const big = await request(app).get('/api/products?limit=100000');
        expect(big.body.data.products).toHaveLength(100);
        expect(big.body.data.pagination).toMatchObject({ limit: 100, total: 105, pages: 2 });
        const zero = await request(app).get('/api/products?limit=0&page=-3');
        expect(zero.body.data.pagination).toMatchObject({ page: 1, limit: 1 });
        const junk = await request(app).get('/api/products?limit=abc&page=xyz');
        expect(junk.body.data.pagination).toMatchObject({ page: 1, limit: 12 });
        const p2 = await request(app).get('/api/products?limit=100&page=2');
        expect(p2.body.data.products).toHaveLength(5);
    });

    it('?admin=1 has no effect, even with an admin token', async () => {
        const { token } = await createAdmin();
        await createProduct({ name: 'Hidden', isActive: false });
        await createProduct({ name: 'Shown' });
        for (const req of [
            request(app).get('/api/products?admin=1'),
            request(app).get('/api/products?admin=1').set('Authorization', `Bearer ${token}`),
        ]) {
            expect((await req).body.data.products.map((p: any) => p.name)).toEqual(['Shown']);
        }
    });

    it('sort keeps working and unknown sorts fall back to newest first', async () => {
        await createProduct({ name: 'Cheap', price: 10 });
        await createProduct({ name: 'Dear', price: 99 });
        const asc = await request(app).get('/api/products?sort=price');
        expect(asc.body.data.products.map((p: any) => p.name)).toEqual(['Cheap', 'Dear']);
        const desc = await request(app).get('/api/products?sort=-price');
        expect(desc.body.data.products.map((p: any) => p.name)).toEqual(['Dear', 'Cheap']);
        const junk = await request(app).get('/api/products?sort=$where');
        expect(junk.status).toBe(200);
        expect(junk.body.data.products.map((p: any) => p.name)).toEqual(['Dear', 'Cheap']);
    });
});

describe('D-10 public GET /products/:id', () => {
    it('hidden product → 404 for the public and for customers; 200 for admins', async () => {
        const { token: adminToken } = await createAdmin();
        const { token: userToken } = await createUser();
        const hidden = await createProduct({ isActive: false });
        expect((await request(app).get(`/api/products/${hidden._id}`)).status).toBe(404);
        expect((await request(app).get(`/api/products/${hidden._id}`).set('Authorization', `Bearer ${userToken}`)).status).toBe(404);
        const asAdmin = await request(app).get(`/api/products/${hidden._id}`).set('Authorization', `Bearer ${adminToken}`);
        expect(asAdmin.status).toBe(200);
        expect(asAdmin.body.data.product.isActive).toBe(false);
    });

    it('the 404 for a hidden product is identical to the one for a missing product', async () => {
        const hidden = await createProduct({ isActive: false });
        const a = await request(app).get(`/api/products/${hidden._id}`);
        const b = await request(app).get('/api/products/0123456789abcdef01234567');
        expect(a.body).toEqual(b.body);
    });

    it('orders containing a hidden product still show the item snapshot', async () => {
        const { user, token } = await createUser();
        const hidden = await createProduct({ name: 'Retired lamp', isActive: false });
        await insertOrder({ product: hidden, customer: { userId: user._id } });
        const res = await request(app).get('/api/orders/my-orders').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.data.orders[0].items[0].productName).toBe('Retired lamp');
    });
});

describe('HIGH-12 GET /products/admin/all', () => {
    it('lists hidden and active products with counts; status filter works', async () => {
        const { token } = await createAdmin();
        await createProduct({ name: 'Shown' });
        await createProduct({ name: 'Hidden', isActive: false });
        const auth = { Authorization: `Bearer ${token}` };

        const all = await request(app).get('/api/products/admin/all').set(auth);
        expect(all.status).toBe(200);
        expect(all.body.data.products.map((p: any) => p.name).sort()).toEqual(['Hidden', 'Shown']);
        expect(all.body.data.counts).toEqual({ all: 2, active: 1, hidden: 1 });

        const hidden = await request(app).get('/api/products/admin/all?status=hidden').set(auth);
        expect(hidden.body.data.products.map((p: any) => p.name)).toEqual(['Hidden']);
        expect(hidden.body.data.products[0].isActive).toBe(false);
        const active = await request(app).get('/api/products/admin/all?status=active').set(auth);
        expect(active.body.data.products.map((p: any) => p.name)).toEqual(['Shown']);
        const junk = await request(app).get('/api/products/admin/all?status=weird').set(auth);
        expect(junk.body.data.products).toHaveLength(2);
    });

    it('hide → still in the admin list, gone from the shop; show → back in the shop', async () => {
        const { token } = await createAdmin();
        const auth = { Authorization: `Bearer ${token}` };
        const p = await createProduct({ name: 'Toggled' });
        await request(app).patch(`/api/products/${p._id}/toggle`).set(auth);
        expect((await request(app).get('/api/products')).body.data.products).toHaveLength(0);
        const adminList = await request(app).get('/api/products/admin/all').set(auth);
        expect(adminList.body.data.products[0]).toMatchObject({ name: 'Toggled', isActive: false });
        await request(app).patch(`/api/products/${p._id}/toggle`).set(auth);
        expect((await request(app).get('/api/products')).body.data.products.map((x: any) => x.name)).toEqual(['Toggled']);
    });

    it('search matches name or category literally; counts follow the search', async () => {
        const { token } = await createAdmin();
        const auth = { Authorization: `Bearer ${token}` };
        await createProduct({ name: 'Jute Basket', category: 'Baskets' });
        await createProduct({ name: 'Clay Pot', category: 'Jute Crafts', isActive: false });
        await createProduct({ name: 'Lamp', category: 'Lighting' });
        const res = await request(app).get('/api/products/admin/all').query({ search: 'jute' }).set(auth);
        expect(res.body.data.products.map((p: any) => p.name).sort()).toEqual(['Clay Pot', 'Jute Basket']);
        expect(res.body.data.counts).toEqual({ all: 2, active: 1, hidden: 1 });
        const redos = await request(app).get('/api/products/admin/all').query({ search: '(a+)+$' }).set(auth);
        expect(redos.body.data.products).toHaveLength(0);
    });

    it('server-side pagination, 20 by default, capped at 200 (no more 200-product ceiling for the UI)', async () => {
        const { token } = await createAdmin();
        const auth = { Authorization: `Bearer ${token}` };
        await many(205, { isActive: false });
        const first = await request(app).get('/api/products/admin/all').set(auth);
        expect(first.body.data.products).toHaveLength(20);
        expect(first.body.data.pagination).toMatchObject({ page: 1, limit: 20, total: 205, pages: 11 });
        const big = await request(app).get('/api/products/admin/all?limit=5000').set(auth);
        expect(big.body.data.products).toHaveLength(200);
        const last = await request(app).get('/api/products/admin/all?limit=200&page=2').set(auth);
        expect(last.body.data.products).toHaveLength(5);
    });

    it('is admin-only', async () => {
        const { token } = await createUser();
        expect((await request(app).get('/api/products/admin/all')).status).toBe(401);
        expect((await request(app).get('/api/products/admin/all').set('Authorization', `Bearer ${token}`)).status).toBe(401);
    });
});

describe('HIGH-13 order lists', () => {
    it('admin order search is literal and status must be a real status', async () => {
        const { token } = await createAdmin();
        const auth = { Authorization: `Bearer ${token}` };
        const o = await insertOrder();
        const ok = await request(app).get('/api/orders/admin/all').query({ search: o.orderNumber }).set(auth);
        expect(ok.body.data.orders.map((x: any) => x.orderNumber)).toEqual([o.orderNumber]);
        const redos = await request(app).get('/api/orders/admin/all').query({ search: '(a+)+$' }).set(auth);
        expect(redos.status).toBe(200);
        expect(redos.body.data.orders).toHaveLength(0);
        expect((await request(app).get('/api/orders/admin/all?status=bogus').set(auth)).status).toBe(400);
        expect((await request(app).get('/api/orders/admin/all?status=all').set(auth)).status).toBe(200);
        expect((await request(app).get('/api/orders/admin/all?status=new').set(auth)).body.data.orders).toHaveLength(1);
    });

    it('admin order list still honours limit=1000 (today’s admin pages) but not more', async () => {
        const { token } = await createAdmin();
        const res = await request(app).get('/api/orders/admin/all?limit=999999').set('Authorization', `Bearer ${token}`);
        expect(res.body.data.pagination.limit).toBe(1000);
    });

    it('my-orders page size is capped at 100', async () => {
        const { token } = await createUser();
        const res = await request(app).get('/api/orders/my-orders?limit=100000').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.data.pagination.limit).toBe(100);
    });
});
