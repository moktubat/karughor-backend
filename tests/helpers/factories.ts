import Admin from '../../src/models/Admin.model.js';
import User from '../../src/models/User.model.js';
import Product from '../../src/models/Product.model.js';
import Order from '../../src/models/Order.model.js';
import Settings from '../../src/models/Settings.model.js';
import { generateToken } from '../../src/config/jwt.js';

// All data here is synthetic. Phone numbers use the 019000000xx range.

let seq = 0;
const next = () => ++seq;

export async function createAdmin(overrides: Record<string, unknown> = {}) {
    const n = next();
    const admin = await Admin.create({
        fullName: `Test Admin ${n}`,
        email: `admin${n}@example.test`,
        password: 'AdminPass1',
        role: 'super_admin',
        ...overrides,
    });
    const token = generateToken({ adminId: admin._id.toString(), email: admin.email });
    return { admin, token };
}

export async function createUser(overrides: Record<string, unknown> = {}) {
    const n = next();
    const user = await User.create({
        fullName: `Test User ${n}`,
        phone: `019000000${String(n).padStart(2, '0')}`,
        password: 'UserPass1',
        ...overrides,
    });
    const token = generateToken({ userId: user._id.toString(), phone: user.phone });
    return { user, token };
}

export async function createProduct(overrides: Record<string, unknown> = {}) {
    const n = next();
    return Product.create({
        name: `Test Product ${n}`,
        description: 'Synthetic test product',
        category: 'Test Category',
        price: 1000,
        stock: 10,
        images: [`https://res.cloudinary.com/test-cloud/image/upload/v1/karughor/products/seed-${n}.jpg`],
        ...overrides,
    });
}

export async function createSettings(overrides: Record<string, unknown> = {}) {
    return Settings.create({ insideDhakaCharge: 70, outsideDhakaCharge: 120, ...overrides });
}

export function orderPayload(items: { productId: string; quantity: number }[], customer: Record<string, unknown> = {}) {
    return {
        customer: {
            name: 'Guest Customer',
            phone: '01900000099',
            email: '',
            address: { street: '1 Test Road', area: 'Test Area', city: 'Dhaka', deliveryLocation: 'inside_dhaka' },
            ...customer,
        },
        items,
        notes: '',
    };
}

/** Inserts an order directly (bypassing the API), e.g. a historical guest order. */
export async function insertOrder(fields: Record<string, any> = {}) {
    const n = next();
    const product = fields.product ?? (await createProduct());
    return Order.create({
        orderNumber: `ORD-8${String(n).padStart(4, "0")}`, // same format as real numbers; 8xxxx never collides with the counter in tests
        customer: {
            name: 'Someone',
            phone: '01900000098',
            address: { street: '2 Test Road', area: 'Area', city: 'Dhaka', deliveryLocation: 'inside_dhaka' },
            ...(fields.customer ?? {}),
        },
        items: [{ productId: product._id, productName: product.name, price: product.price, quantity: 1, subtotal: product.price }],
        subtotal: product.price,
        deliveryCharge: 70,
        total: product.price + 70,
        status: fields.status ?? 'new',
        statusHistory: [{ status: fields.status ?? 'new', timestamp: new Date() }],
        ...(fields.createdAt ? { orderDate: fields.createdAt } : {}),
    });
}

/** The 6-digit code from a password-reset email (the template renders one element per digit). */
export function otpFromEmail(html: string): string {
    const block = html.slice(html.indexOf('<!-- OTP Display -->'));
    const digits = block.replace(/<[^>]*>/g, '').replace(/\D/g, '');
    if (digits.length < 6) throw new Error('No OTP in email');
    return digits.slice(0, 6);
}
