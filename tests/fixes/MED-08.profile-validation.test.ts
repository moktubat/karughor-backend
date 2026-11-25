/**
 * MED-08 — user and admin profile updates are validated, whitelisted and
 * merged (a partial address update keeps the other address fields).
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import User from '../../src/models/User.model.js';
import Admin from '../../src/models/Admin.model.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createUser } from '../helpers/factories.js';

useTestDb();

describe('MED-08 user profile', () => {
    const put = (token: string, body: unknown) => request(app).put('/api/users/profile').set('Authorization', `Bearer ${token}`).send(body);

    it('accepts what the profile page sends', async () => {
        const { token } = await createUser();
        const res = await put(token, { fullName: 'New Name', email: 'new@example.test', address: { street: '1 Road', area: 'Area', city: 'Dhaka' } });
        expect(res.status).toBe(200);
        expect(res.body.data.user).toMatchObject({ fullName: 'New Name', email: 'new@example.test', address: { street: '1 Road', city: 'Dhaka' } });
    });

    it('a partial address update keeps the other address fields (deliveryLocation no longer wiped)', async () => {
        const { user, token } = await createUser({ address: { street: 'Old', area: 'A', city: 'Dhaka', deliveryLocation: 'outside_dhaka' } });
        await put(token, { address: { street: 'New street' } });
        const stored = await User.findById(user._id);
        expect(stored!.address).toMatchObject({ street: 'New street', area: 'A', city: 'Dhaka', deliveryLocation: 'outside_dhaka' });
    });

    it('rejects an invalid email, a too-short name and an overlong street with 400', async () => {
        const { token } = await createUser();
        for (const body of [{ email: 'not-an-email' }, { fullName: 'ab' }, { address: { street: 'x'.repeat(301) } }, { address: { deliveryLocation: 'mars' } }]) {
            expect((await put(token, body)).status, JSON.stringify(body)).toBe(400);
        }
    });

    it('ignores fields a customer must not change (phone, isActive, password, isGuest, wishlist)', async () => {
        const { user, token } = await createUser();
        const res = await put(token, { phone: '01999999999', isActive: false, password: 'hacked', isGuest: true, wishlist: ['64b000000000000000000000'], fullName: 'Still Me' });
        expect(res.status).toBe(200);
        const stored = await User.findById(user._id).select('+password');
        expect(stored!.phone).toBe(user.phone);
        expect(stored!.isActive).toBe(true);
        expect(stored!.isGuest).toBe(false);
        expect(stored!.wishlist).toHaveLength(0);
        expect(await stored!.comparePassword('UserPass1')).toBe(true);
        expect(stored!.fullName).toBe('Still Me');
    });

    it('an empty email clears it', async () => {
        const { user, token } = await createUser({ email: 'old@example.test' });
        await put(token, { email: '' });
        expect((await User.findById(user._id))!.email).toBeUndefined();
    });
});

describe('MED-08 admin profile', () => {
    const put = (token: string, body: unknown) => request(app).put('/api/admin/profile').set('Authorization', `Bearer ${token}`).send(body);

    it('accepts the two forms the admin page sends, each without wiping the other', async () => {
        const { admin, token } = await createAdmin({ phone: '01700000001' });
        expect((await put(token, { storeInfo: { name: 'Karughor', email: 'shop@example.test', phone: '01700000002', address: 'Dhaka' } })).status).toBe(200);
        expect((await put(token, { fullName: 'Renamed Admin', phone: '01700000003' })).status).toBe(200);
        const stored = await Admin.findById(admin._id);
        expect(stored!.fullName).toBe('Renamed Admin');
        expect(stored!.storeInfo).toMatchObject({ name: 'Karughor', email: 'shop@example.test' });
    });

    it('cannot change role, email, isActive or password through the profile endpoint', async () => {
        const { admin, token } = await createAdmin({ role: 'admin' });
        await put(token, { role: 'super_admin', email: 'takeover@example.test', isActive: false, password: 'x' });
        const stored = await Admin.findById(admin._id).select('+password');
        expect(stored!.role).toBe('admin');
        expect(stored!.email).toBe(admin.email);
        expect(stored!.isActive).toBe(true);
        expect(await stored!.comparePassword('AdminPass1')).toBe(true);
    });

    it('rejects an invalid store email or phone', async () => {
        const { token } = await createAdmin();
        expect((await put(token, { storeInfo: { email: 'nope' } })).status).toBe(400);
        expect((await put(token, { phone: 'call me' })).status).toBe(400);
    });
});
