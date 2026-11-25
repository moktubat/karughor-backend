import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, inject } from 'vitest';

/**
 * Connects mongoose to the in-memory replica set, using a fresh database per
 * test file, and empties every collection before each test.
 *
 * Safety: refuses to run against anything that is not a loopback address, so
 * a misconfigured environment can never touch a real (e.g. production) DB.
 */
export function useTestDb() {
    beforeAll(async () => {
        const uri = inject('mongoUri');
        if (!/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(uri)) {
            throw new Error('Refusing to run tests against a non-local MongoDB URI');
        }
        const dbName = `karughor_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
        await mongoose.connect(uri, { dbName });
        // Make sure indexes (e.g. unique phone / orderNumber) exist before tests,
        // and create collections up front: collections cannot be created inside
        // a multi-document transaction on older servers.
        // init() builds indexes the same way production autoIndex does. Its error
        // is ignored on purpose: the Order schema declares orderNumber twice
        // (LOW-18), so one build fails exactly as it does in production while the
        // unique index is still created.
        await Promise.all(
            Object.values(mongoose.models).map((m) => m.createCollection().then(() => m.init()).catch(() => undefined)),
        );
    });

    beforeEach(async () => {
        const collections = await mongoose.connection.db!.collections();
        await Promise.all(collections.map((c) => c.deleteMany({})));
    });

    afterAll(async () => {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });
}
