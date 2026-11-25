/**
 * MED-06 — the error handler maps known errors to correct 4xx codes and never
 * returns internal messages; unknown errors become a generic 500 + requestId.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import Product from '../../src/models/Product.model.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createProduct, createUser } from '../helpers/factories.js';

useTestDb();

afterEach(() => vi.restoreAllMocks());

const expectShape = (body: any, statusCode: number) => {
    expect(body.success).toBe(false);
    expect(body.error.statusCode).toBe(statusCode);
    expect(typeof body.error.message).toBe('string');
    expect(JSON.stringify(body)).not.toMatch(/Cast to|ObjectId failed|stack|at .*\.ts:/);
};

describe('MED-06 error handler', () => {
    it('malformed ids return 400 "Invalid ID" on public and authenticated routes', async () => {
        const { token } = await createUser();
        const { token: adminToken } = await createAdmin();
        const cases = [
            request(app).get('/api/products/not-an-id'),
            request(app).patch('/api/orders/not-an-id/cancel').set('Authorization', `Bearer ${token}`),
            request(app).patch('/api/orders/not-an-id/status').set('Authorization', `Bearer ${adminToken}`).send({ status: 'confirmed' }),
        ];
        for (const res of await Promise.all(cases)) {
            expect(res.status).toBe(400);
            expect(res.body.error.message).toBe('Invalid ID');
            expectShape(res.body, 400);
        }
    });

    it('an invalid or tampered token returns 401 (was 500)', async () => {
        const { token } = await createUser();
        const tampered = token.slice(0, -2) + (token.endsWith('a') ? 'bb' : 'aa');
        for (const t of ['not.a.jwt', tampered]) {
            const res = await request(app).get('/api/users/profile').set('Authorization', `Bearer ${t}`);
            expect(res.status).toBe(401);
            expectShape(res.body, 401);
        }
        const admin = await request(app).get('/api/admin/stats').set('Authorization', 'Bearer not.a.jwt');
        expect(admin.status).toBe(401);
    });

    it('malformed JSON returns 400 without parser internals', async () => {
        const res = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{"phone":');
        expect(res.status).toBe(400);
        expect(res.body.error.message).toBe('Malformed request body');
        expectShape(res.body, 400);
    });

    it('a non-image upload returns 400 (was 500)', async () => {
        const { token } = await createAdmin();
        const res = await request(app)
            .post('/api/products')
            .set('Authorization', `Bearer ${token}`)
            .field('name', 'x')
            .attach('images', Buffer.from('MZ'), { filename: 'tool.exe', contentType: 'application/octet-stream' });
        expect(res.status).toBe(400);
        expect(res.body.error.message).toBe('Only image files are allowed');
    });

    it('an oversized upload returns 413', async () => {
        const { token } = await createAdmin();
        const res = await request(app)
            .post('/api/products')
            .set('Authorization', `Bearer ${token}`)
            .attach('images', Buffer.alloc(5 * 1024 * 1024 + 1), { filename: 'big.png', contentType: 'image/png' });
        expect(res.status).toBe(413);
    });

    it('unexpected errors return a generic 500 with a request id and log details server-side only', async () => {
        const p = await createProduct();
        vi.spyOn(Product, 'findById').mockImplementationOnce(() => {
            throw new Error('connection string mongodb://secret-host leaked');
        });
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const res = await request(app).get(`/api/products/${p.id}`);

        expect(res.status).toBe(500);
        expect(res.body.error.message).toBe('Something went wrong. Please try again.');
        expect(res.body.error.requestId).toMatch(/^[0-9a-f-]{36}$/);
        expect(JSON.stringify(res.body)).not.toContain('secret-host');
        expect(String(logged.mock.calls[0]?.[0])).toContain(res.body.error.requestId);
    });

    it('our own ApiError messages and validation details are unchanged', async () => {
        const res = await request(app).get('/api/products/64b000000000000000000000');
        expect(res.status).toBe(404);
        expect(res.body.error.message).toBe('Product not found');
        const v = await request(app).post('/api/auth/login').send({});
        expect(v.status).toBe(400);
        expect(v.body.error.details.length).toBeGreaterThan(0);
    });
});
