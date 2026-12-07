/**
 * Disposable backend for the frontend's Playwright smoke tests (QA-01).
 *
 * - Starts an in-memory MongoDB replica set (transactions work) and seeds a
 *   synthetic admin, settings, a category and products.
 * - Overwrites every environment variable the app reads BEFORE importing it,
 *   so the real .env, the production database, SMTP and Cloudinary are never
 *   used. (The real app never reads .env itself: only src/server.ts loads it.)
 * - Everything lives in memory and disappears when the process exits.
 *
 * Run: npm run e2e:server   (E2E_API_PORT, default 5055; E2E_FRONTEND_URL,
 * default http://localhost:3100)
 */
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';

// Synthetic, E2E-only credentials. They exist only in this in-memory database.
export const E2E_ADMIN = { email: 'e2e-admin@example.test', password: 'E2eAdminPass1' };

const PORT = Number(process.env.E2E_API_PORT || 5055);

Object.assign(process.env, {
    NODE_ENV: 'test',
    JWT_SECRET: 'e2e-only-secret-not-used-anywhere-else',
    JWT_EXPIRE: '1h',
    FRONTEND_URL: process.env.E2E_FRONTEND_URL || 'http://localhost:3100',
    EMAIL_HOST: '127.0.0.1',
    EMAIL_PORT: '1',
    CLOUDINARY_CLOUD_NAME: 'e2e-cloud',
    CLOUDINARY_API_KEY: 'e2e-key',
    CLOUDINARY_API_SECRET: 'e2e-secret',
});
delete process.env.EMAIL_USER; // sendMail() becomes a no-op
delete process.env.EMAIL_PASS;

async function main() {
    const replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: 'wiredTiger' },
        instanceOpts: [{ ip: '127.0.0.1' }],
    });
    const uri = replSet.getUri();
    if (!/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(uri)) throw new Error('Refusing to use a non-local MongoDB');
    process.env.MONGODB_URI = uri;
    await mongoose.connect(uri, { dbName: 'karughor_e2e' });

    const { default: app } = await import('../src/app.js');
    const { default: Admin } = await import('../src/models/Admin.model.js');
    const { default: Product } = await import('../src/models/Product.model.js');
    const { default: Settings } = await import('../src/models/Settings.model.js');
    const { default: Category } = await import('../src/models/Category.model.js');

    await Promise.all(Object.values(mongoose.models).map((m) => m.createCollection().then(() => m.init()).catch(() => undefined)));

    await Admin.create({ fullName: 'E2E Admin', ...E2E_ADMIN, role: 'super_admin' });
    await Settings.create({ insideDhakaCharge: 70, outsideDhakaCharge: 120 });
    await Category.create({ name: 'Jute Rug', slug: 'jute-rug', isActive: true, sortOrder: 1 }).catch(() => undefined);
    const img = (n: number) => `https://res.cloudinary.com/e2e-cloud/image/upload/v1/karughor/products/e2e-${n}.jpg`;
    await Product.create([
        { name: 'E2E Jute Rug', description: 'Synthetic product for smoke tests', category: 'Jute Rug', price: 1200, stock: 50, images: [img(1)] },
        { name: 'E2E Round Rug', description: 'Second synthetic product', category: 'Jute Rug', price: 800, stock: 20, images: [img(2)] },
    ]);

    const server = app.listen(PORT, () => console.log(`[e2e] API ready on http://localhost:${PORT}/api`));

    const stop = async () => {
        server.close();
        await mongoose.disconnect();
        await replSet.stop();
        process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
}

main().catch((e) => {
    console.error('[e2e] failed to start:', e?.message);
    process.exit(1);
});
