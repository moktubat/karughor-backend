import { vi } from 'vitest';

// ── Safe environment ─────────────────────────────────────────────────────────
// Overwrite (not default) every variable the app reads, so nothing from a
// developer shell or a real .env can leak into tests.
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-only-secret-not-used-anywhere-else';
process.env.JWT_EXPIRE = '1h';
process.env.FRONTEND_URL = 'http://localhost:3000';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/never-used-by-tests';
process.env.EMAIL_HOST = '127.0.0.1';
process.env.EMAIL_PORT = '1';
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.CLOUDINARY_API_KEY = 'test-key';
process.env.CLOUDINARY_API_SECRET = 'test-secret';

// ── External services are always mocked ──────────────────────────────────────
export const sentMail: { to: string; subject: string; html: string }[] = [];

vi.mock('../../src/config/email.js', () => ({
    sendMail: vi.fn(async (opts: { to: string; subject: string; html: string }) => {
        sentMail.push(opts);
        return true;
    }),
    default: {},
}));

vi.mock('../../src/config/cloudinary.js', () => ({
    default: {
        uploader: { destroy: vi.fn(async () => ({ result: 'ok' })) },
        config: vi.fn(),
    },
}));

// Replace the Cloudinary-backed multer storage with an in-memory fake that
// "uploads" each file to a deterministic fake Cloudinary URL. The real
// fileFilter and size limit are kept so upload validation is still exercised.
vi.mock('../../src/config/multer.js', async () => {
    const multer = (await import('multer')).default;
    const { ApiError } = await import('../../src/utils/ApiError.js');
    let n = 0;
    const storage: multer.StorageEngine = {
        _handleFile(_req, file, cb) {
            file.stream.resume();
            file.stream.on('end', () => {
                n += 1;
                cb(null, {
                    path: `https://res.cloudinary.com/test-cloud/image/upload/v1/karughor/products/test-${n}.jpg`,
                } as Partial<Express.Multer.File>);
            });
        },
        _removeFile(_req, _file, cb) {
            cb(null);
        },
    };
    const fileFilter: multer.Options['fileFilter'] = (_req, file, cb) => {
        const allowed = /jpeg|jpg|png|gif|webp/;
        if (allowed.test(file.originalname.toLowerCase()) && allowed.test(file.mimetype)) cb(null, true);
        else cb(new ApiError(400, 'Only image files are allowed'));
    };
    return { upload: multer({ storage, limits: { fileSize: 5 * 1024 * 1024 }, fileFilter }) };
});

// Rate limiters keep in-memory counters per process; with many requests per
// file they would turn unrelated tests into 429s. Characterisation/behaviour
// tests run with pass-through limiters; limiter behaviour itself is tested in
// a dedicated file that unmocks this module (added with HIGH-01).
vi.mock('../../src/middleware/rateLimit.middleware.js', () => {
    const pass = (_req: unknown, _res: unknown, next: () => void) => next();
    return {
        generalLimiter: pass, authLimiter: pass, otpLimiter: pass,
        userLoginAccountLimiter: pass, adminLoginAccountLimiter: pass,
        forgotPasswordAccountLimiter: pass, resetPasswordAccountLimiter: pass,
        trackOrderIpLimiter: pass, trackOrderNumberLimiter: pass,
        normalisePhoneKey: (p: unknown) => (typeof p === 'string' ? p.replace(/D/g, '') : null),
    };
});

// The error middleware logs every handled error with console.error. Keep test
// output readable; set TEST_VERBOSE=1 to see the logs.
if (!process.env.TEST_VERBOSE) {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
}
