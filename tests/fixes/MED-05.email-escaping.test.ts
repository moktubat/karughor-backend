/**
 * MED-05 — customer- and admin-supplied text is HTML-escaped in every email.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import {
    escapeHtml, forgotPasswordEmailTemplate, orderConfirmationTemplate, welcomeEmailTemplate,
} from '../../src/utils/emailTemplates.js';
import { useTestDb } from '../helpers/db.js';
import { createProduct, orderPayload } from '../helpers/factories.js';
import { sentMail } from '../setup/testEnv.js';

useTestDb();

const EVIL = '<a href="https://evil.example">Click</a><script>alert(1)</script>\'';

describe('MED-05 email escaping', () => {
    it('escapeHtml escapes the five HTML-significant characters', () => {
        expect(escapeHtml(`& < > " '`)).toBe('&amp; &lt; &gt; &quot; &#39;');
        expect(escapeHtml(undefined)).toBe('');
        expect(escapeHtml(42)).toBe('42');
    });

    it('welcome and reset templates escape the name', () => {
        for (const html of [
            welcomeEmailTemplate({ fullName: EVIL, phone: '01900000001', email: 'x@example.test' }),
            forgotPasswordEmailTemplate({ fullName: EVIL, phone: '01900000001', otp: '123456', expiresInMinutes: 10 }),
        ]) {
            expect(html).not.toContain('<a href="https://evil.example">');
            expect(html).not.toContain('<script>');
            expect(html).toContain('&lt;a href=&quot;https://evil.example&quot;&gt;');
        }
    });

    it('order template escapes name, address, notes and product names; numbers and labels unchanged', () => {
        const html = orderConfirmationTemplate({
            customerName: EVIL,
            orderNumber: 'ORD-00001',
            items: [{ productName: EVIL, quantity: 2, price: 100, subtotal: 200 }],
            subtotal: 200,
            deliveryCharge: 70,
            total: 270,
            deliveryLocation: 'inside_dhaka',
            address: { street: EVIL, area: EVIL, city: EVIL },
            customerNotes: EVIL,
        });
        expect(html).not.toContain('<script>');
        expect(html).not.toContain('<a href="https://evil.example">');
        expect(html).toContain('৳270');
        expect(html).toContain('Inside Dhaka');
    });

    it('end to end: a checkout with HTML in the name and notes sends an escaped confirmation', async () => {
        const p = await createProduct();
        sentMail.length = 0;
        const body = orderPayload([{ productId: p.id, quantity: 1 }], { name: EVIL, email: 'buyer@example.test' });
        (body as any).notes = EVIL;
        expect((await request(app).post('/api/orders/guest').send(body)).status).toBe(201);
        const mail = sentMail.at(-1)!;
        expect(mail.to).toBe('buyer@example.test');
        expect(mail.html).not.toContain('<script>');
        expect(mail.html).not.toContain('<a href="https://evil.example">');
    });
});
