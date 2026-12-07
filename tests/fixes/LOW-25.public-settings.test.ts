/**
 * LOW-25: the public settings endpoint returns only storefront fields.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import Order from '../../src/models/Order.model.js';
import Product from '../../src/models/Product.model.js';
import Settings from '../../src/models/Settings.model.js';
import { useTestDb } from '../helpers/db.js';
import { createAdmin, createProduct, createSettings, createUser, insertOrder, orderPayload } from '../helpers/factories.js';

useTestDb();

const checkout = (productId: string, quantity = 1, customer: Record<string, unknown> = {}) =>
    request(app).post('/api/orders/guest').send(orderPayload([{ productId, quantity }], customer));

describe('LOW-25 public settings view', () => {
    it('visitors get only the storefront fields; admins get the full document', async () => {
        await createSettings({ autoCancel: true, taxPercentage: 5 });
        const { token } = await createAdmin();
        const pub = (await request(app).get('/api/settings')).body.data.settings;
        expect(Object.keys(pub).sort()).toEqual(['codEnabled', 'insideDhakaCharge', 'maxCodAmount', 'outsideDhakaCharge', 'taxPercentage']);
        const full = (await request(app).get('/api/settings').set('Authorization', `Bearer ${token}`)).body.data.settings;
        expect(full).toMatchObject({ autoCancel: true, autoCancelHours: 48 });
        expect(full._id).toBeTruthy();
    });

    it('a customer token or a bad token gets the public view, not an error', async () => {
        const { token } = await createUser();
        for (const auth of [`Bearer ${token}`, 'Bearer not.a.jwt']) {
            const res = await request(app).get('/api/settings').set('Authorization', auth);
            expect(res.status).toBe(200);
            expect(res.body.data.settings.autoCancel).toBeUndefined();
        }
    });
});
