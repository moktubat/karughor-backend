import { defineConfig } from 'vitest/config';

// Backend test harness (QA-01).
// - globalSetup starts ONE in-memory MongoDB replica set (transactions need a
//   replica set) and shares its URI with every test file via `provide/inject`.
// - setupFiles sets a safe test environment and mocks every external service
//   (SMTP, Cloudinary uploads/deletes) BEFORE application modules are imported.
// - The real .env is never loaded: src/app.ts does not import dotenv.
export default defineConfig({
    test: {
        environment: 'node',
        include: ['tests/**/*.test.ts'],
        globalSetup: ['tests/setup/globalSetup.ts'],
        setupFiles: ['tests/setup/testEnv.ts'],
        // Files share one mongod but each uses its own database; run them one at
        // a time to keep transaction-heavy tests deterministic on small machines.
        fileParallelism: false,
        testTimeout: 30_000,
        hookTimeout: 120_000,
    },
});
