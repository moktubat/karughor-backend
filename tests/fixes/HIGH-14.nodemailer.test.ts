/**
 * HIGH-14 (3.2): nodemailer 10. The rest of the suite mocks src/config/email,
 * so this file exercises the real library: the real module loads, keeps its
 * "no credentials → false" behaviour, and nodemailer 10 builds a message from
 * exactly the options sendMail passes. Uses the offline stream transport;
 * nothing is sent anywhere.
 */
import { describe, expect, it, vi } from 'vitest';
import nodemailer from 'nodemailer';

vi.unmock('../../src/config/email.js');

describe('HIGH-14 nodemailer 10', () => {
    it('the real email module loads and returns false without SMTP credentials', async () => {
        const { sendMail } = await import('../../src/config/email.js');
        expect(await sendMail({ to: 'someone@example.test', subject: 'x', html: '<p>x</p>' })).toBe(false);
    });

    it('builds a message from the options our sendMail uses (from, to, subject, html)', async () => {
        const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
        const info = await transport.sendMail({
            from: 'Karughor <shop@example.test>',
            to: 'customer@example.test',
            subject: 'Order ORD-00001 confirmed',
            html: '<p>Thank you &amp; welcome</p>',
        });
        const raw = (info.message as Buffer).toString();
        expect(raw).toContain('Subject: Order ORD-00001 confirmed');
        expect(raw).toContain('To: customer@example.test');
        expect(raw).toContain('Content-Type: text/html');
        expect(info.envelope).toEqual({ from: 'shop@example.test', to: ['customer@example.test'] });
    });

    it('our SMTP transport options are accepted by nodemailer 10', () => {
        const transport = nodemailer.createTransport({
            host: '127.0.0.1',
            port: 1,
            secure: false,
            auth: { user: 'u', pass: 'p' },
        });
        expect(transport.transporter.name).toBe('SMTP');
        transport.close();
    });
});
