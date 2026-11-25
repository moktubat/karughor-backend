import { z } from 'zod';

/**
 * MED-04: the ONE password policy, used for registration, password reset and
 * user/admin password changes. Mirrors karughor/src/lib/validation/password.ts.
 * Max 72: bcrypt ignores everything after 72 bytes.
 */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 72;

export const passwordPolicy = z
    .string()
    .min(PASSWORD_MIN, `Password must be at least ${PASSWORD_MIN} characters`)
    .max(PASSWORD_MAX, `Password must be at most ${PASSWORD_MAX} characters`)
    .regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/, 'Password must contain uppercase, lowercase, and number');

export const changePasswordSchema = z
    .object({
        currentPassword: z.string().min(1, 'Current password is required').max(200),
        newPassword: passwordPolicy,
    })
    .refine((d) => d.currentPassword !== d.newPassword, {
        message: 'New password must be different from current password',
        path: ['newPassword'],
    });
