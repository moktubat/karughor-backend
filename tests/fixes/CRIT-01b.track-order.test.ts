/**
 * CRIT-01 (b) — POST /api/orders/track: guest tracking by order number +
 * phone, reduced view without personal data, strict rate limits.
 * Uses the REAL rate limiters.
 */
import { describe, expect, it, vi } from 'vitest';
vi.unmock('../../src/middleware/rateLimit.middleware.js');

import request from 'supertest';
import app from '../../src/app.js';
import { useTestDb } from '../helpers/db.js';
import { insertOrder } from '../helpers/factories.js';
import Order from '../../src/models/Order.model.js';

useTestDb();

let ipSeq = 0;
const freshIp = () => `192.0.2.${++ipSeq % 250}`; // TEST-NET-1
const track = (body: Record<string, unknown>, ip = freshIp()) =>
    request(app).post('/api/orders/track').set('X-Forwarded-For', ip).send(body);

const PII = {
    name: 'Private Person',
    phone: '01912345678',
    email: 'private.person@example.test',
    address: { street: '42 Secret Lane', area: 'Hidden Area', city: 'Dhaka', deliveryLocation: 'inside_dhaka' },
};

async function guestOrder() {
    const order = await insertOrder({ customer: PII });
    await Order.updateOne({ _id: order._id }, { customerNotes: 'leave with the guard, flat 7B', adminNotes: 'VIP' });
    return order;
}

describe('CRIT-01b order tracking', () => {
    it('correct order number + phone → status, items and totals', async () => {
        const order = await guestOrder();
        const res = await track({ orderNumber: order.orderNumber, phone: PII.phone });
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body.data.order).toMatchObject({
            orderNumber: order.orderNumber,
            status: 'new',
            total: order.total,
            deliveryLocation: 'inside_dhaka',
        });
        expect(res.body.data.order.items[0]).toMatchObject({ quantity: 1 });
        expect(res.body.data.order.statusHistory[0]).toEqual({ status: 'new', timestamp: expect.any(String) });
    });

    it('never exposes name, phone, email, address, notes or ids', async () => {
        const order = await guestOrder();
        const res = await track({ orderNumber: order.orderNumber, phone: PII.phone });
        const body = JSON.stringify(res.body);
        for (const secret of [PII.name, PII.phone, PII.phone.slice(1), PII.email, PII.address.street, PII.address.area, 'flat 7B', 'VIP', order.id]) {
            expect(body, secret).not.toContain(secret);
        }
        expect(Object.keys(res.body.data.order)).not.toEqual(expect.arrayContaining(['customer', '_id', 'customerNotes', 'adminNotes']));
    });

    it('accepts the same phone in other formats (+880, spaces) and a lower-case order number', async () => {
        const order = await guestOrder();
        expect((await track({ orderNumber: order.orderNumber.toLowerCase(), phone: '+880 1912-345678' })).status).toBe(200);
    });

    it('wrong phone and unknown order number give the identical 404', async () => {
        const order = await guestOrder();
        const wrongPhone = await track({ orderNumber: order.orderNumber, phone: '01900000000' });
        const unknown = await track({ orderNumber: 'ORD-99999', phone: PII.phone });
        expect(wrongPhone.status).toBe(404);
        expect(unknown.status).toBe(404);
        expect(wrongPhone.body).toEqual(unknown.body);
    });

    it('missing or malformed fields → 400 (and nothing about the order)', async () => {
        const order = await guestOrder();
        for (const body of [{ orderNumber: order.orderNumber }, { phone: PII.phone }, { orderNumber: 'abc', phone: PII.phone }, { orderNumber: order.orderNumber, phone: 'x' }]) {
            const res = await track(body);
            expect(res.status, JSON.stringify(body)).toBe(400);
            expect(JSON.stringify(res.body)).not.toContain(order.orderNumber);
        }
    });

    it('an order number cannot be brute-forced: 5 wrong phones from rotating IPs lock that order for an hour', async () => {
        const order = await guestOrder();
        for (let i = 0; i < 5; i++) expect((await track({ orderNumber: order.orderNumber, phone: `0190000000${i}` })).status).toBe(404);
        // Even the right phone is refused now, from a brand-new IP…
        expect((await track({ orderNumber: order.orderNumber, phone: PII.phone })).status).toBe(429);
        // …while other orders are unaffected.
        const other = await insertOrder({ customer: { phone: '01987654321' } });
        expect((await track({ orderNumber: other.orderNumber, phone: '01987654321' })).status).toBe(200);
    });

    it('successful lookups do not count towards the per-order limit', async () => {
        const order = await guestOrder();
        for (let i = 0; i < 8; i++) expect((await track({ orderNumber: order.orderNumber, phone: PII.phone })).status).toBe(200);
    });

    it('one IP is limited to 20 tracking requests per hour (enumeration across order numbers)', async () => {
        const ip = '198.18.0.1';
        for (let i = 0; i < 20; i++) {
            const n = String(10000 + i);
            expect((await track({ orderNumber: `ORD-${n}`, phone: PII.phone }, ip)).status).toBe(404);
        }
        expect((await track({ orderNumber: 'ORD-20000', phone: PII.phone }, ip)).status).toBe(429);
    });
});

describe('CRIT-01b legacy order numbers', () => {
    it('tracks the 4-digit order numbers used by the first production orders (ORD-0001…)', async () => {
        await insertOrder({ customer: { phone: '01911112222' } });
        await Order.updateOne({}, { orderNumber: 'ORD-0003' });
        const res = await track({ orderNumber: 'ORD-0003', phone: '01911112222' });
        expect(res.status).toBe(200);
        expect(res.body.data.order.orderNumber).toBe('ORD-0003');
    });
});
