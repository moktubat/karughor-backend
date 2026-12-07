/**
 * HIGH-02 — the password-reset OTP is never written to the logs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { useTestDb } from '../helpers/db.js';
import { createUser, otpFromEmail } from '../helpers/factories.js';
import { sentMail } from '../setup/testEnv.js';

useTestDb();
afterEach(() => vi.restoreAllMocks());

describe('HIGH-02 OTP logging', () => {
    it('forgot-password sends the code by email but logs neither the code nor the phone', async () => {
        const { user } = await createUser({ email: 'reset.me@example.test' });
        const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
        sentMail.length = 0;

        const res = await request(app).post('/api/auth/forgot-password').send({ phone: user.phone });

        expect(res.status).toBe(200);
        const mail = sentMail.at(-1)!;
        const code = otpFromEmail(mail.html);
        const logged = spies.flatMap((s) => s.mock.calls.flat()).map(String).join('\n');
        expect(logged).not.toContain(code);
        expect(logged).not.toContain(user.phone);
    });
});
