/**
 * HIGH-11: automatic cancellation of unconfirmed orders.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import Order from '../../src/models/Order.model.js';
import Product from '../../src/models/Product.model.js';
import Settings from '../../src/models/Settings.model.js';
import { runAutoCancel } from '../../src/jobs/autoCancel.job.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createProduct, createSettings, createUser, insertOrder, orderPayload } from '../helpers/factories.js';

useTestDb();

const checkout = (productId: string, quantity = 1, customer: Record<string, unknown> = {}) =>
    request(app).post('/api/orders/guest').send(orderPayload([{ productId, quantity }], customer));

describe('HIGH-11 automatic cancellation', () => {
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3600 * 1000);

    it('live: cancels only "new" orders older than autoCancelHours, restocking each once', async () => {
        await createSettings({ autoCancel: true, autoCancelHours: 48 });
        const p = await createProduct({ stock: 10 });
        const old = await insertOrder({ product: p, createdAt: hoursAgo(49) });
        const fresh = await insertOrder({ product: p, createdAt: hoursAgo(47) });
        const oldConfirmed = await insertOrder({ product: p, status: 'confirmed', createdAt: hoursAgo(100) });

        const r = await runAutoCancel({ mode: 'live' });

        expect(r.cancelled).toEqual([old.orderNumber]);
        expect((await Order.findById(old.id))!.status).toBe('cancelled');
        expect((await Order.findById(old.id))!.statusHistory!.some((h) => /Automatically cancelled/.test(h.note ?? ''))).toBe(true);
        expect((await Order.findById(fresh.id))!.status).toBe('new');
        expect((await Order.findById(oldConfirmed.id))!.status).toBe('confirmed');
        expect((await Product.findById(p.id))!.stock).toBe(11);
    });

    it('running twice (or in parallel) does not cancel or restock twice', async () => {
        await createSettings({ autoCancel: true, autoCancelHours: 1 });
        const p = await createProduct({ stock: 10 });
        await insertOrder({ product: p, createdAt: hoursAgo(2) });
        await Promise.all([runAutoCancel({ mode: 'live' }), runAutoCancel({ mode: 'live' })]);
        const second = await runAutoCancel({ mode: 'live' });
        expect(second.eligible).toEqual([]);
        expect((await Product.findById(p.id))!.stock).toBe(11);
    });

    it('dry-run (the default) reports but changes nothing', async () => {
        await createSettings({ autoCancel: true, autoCancelHours: 1 });
        const p = await createProduct({ stock: 10 });
        const o = await insertOrder({ product: p, createdAt: hoursAgo(5) });
        const r = await runAutoCancel();
        expect(r.mode).toBe('dry-run');
        expect(r.eligible).toEqual([o.orderNumber]);
        expect(r.cancelled).toEqual([]);
        expect((await Order.findById(o.id))!.status).toBe('new');
        expect((await Product.findById(p.id))!.stock).toBe(10);
    });

    it('does nothing when the admin setting is off, or the job is off', async () => {
        await createSettings({ autoCancel: false, autoCancelHours: 1 });
        const o = await insertOrder({ createdAt: hoursAgo(5) });
        expect((await runAutoCancel({ mode: 'live' })).skipped).toBe('setting off');
        await Settings.updateOne({}, { autoCancel: true });
        expect((await runAutoCancel({ mode: 'off' })).skipped).toBe('job off');
        expect((await Order.findById(o.id))!.status).toBe('new');
    });
});

