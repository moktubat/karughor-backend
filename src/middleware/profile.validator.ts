import { z } from 'zod';

// MED-08: whitelisted, length-limited profile updates. Every field is
// optional so partial updates work; unknown fields (phone, isActive, role,
// password, wishlist ...) are stripped by validate().

const optionalEmail = z.union([z.literal(''), z.string().trim().toLowerCase().email('Invalid email').max(254)]).optional();
const optionalPhone = z.union([z.literal(''), z.string().trim().regex(/^[0-9+\-\s()]+$/, 'Invalid phone number').max(20)]).optional();

export const updateUserProfileSchema = z.object({
    fullName: z.string().trim().min(3, 'Name must be at least 3 characters').max(100).optional(),
    email: optionalEmail,
    address: z
        .object({
            street: z.string().trim().max(300).optional(),
            area: z.string().trim().max(100).optional(),
            city: z.string().trim().max(100).optional(),
            deliveryLocation: z.enum(['inside_dhaka', 'outside_dhaka']).optional(),
        })
        .optional(),
});

export const updateAdminProfileSchema = z.object({
    fullName: z.string().trim().min(1, 'Name is required').max(100).optional(),
    phone: optionalPhone,
    storeInfo: z
        .object({
            name: z.string().trim().max(100).optional(),
            email: optionalEmail,
            phone: optionalPhone,
            address: z.string().trim().max(300).optional(),
        })
        .optional(),
});

/** Turns a validated partial update into $set / $unset with dotted paths, so
 *  nested objects (address, storeInfo) are merged, not replaced (MED-08). */
export function toProfileUpdate(body: Record<string, any>, nested: string[]) {
    const $set: Record<string, unknown> = {};
    const $unset: Record<string, 1> = {};
    for (const [key, value] of Object.entries(body)) {
        if (value === undefined) continue;
        if (nested.includes(key) && value && typeof value === 'object') {
            for (const [k, v] of Object.entries(value)) if (v !== undefined) $set[`${key}.${k}`] = v;
        } else if (key === 'email' && value === '') {
            $unset.email = 1; // empty email clears it (keeps the sparse index meaningful)
        } else {
            $set[key] = value;
        }
    }
    return { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) };
}
