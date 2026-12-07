import { z } from 'zod';

// PUT /settings (HIGH-07). The admin page sends back the whole settings
// document it loaded (_id, __v, timestamps, updatedBy ...); those keys are
// stripped, not rejected. Every field is optional so partial updates work.
export const updateSettingsSchema = z.object({
    codEnabled: z.boolean().optional(),
    maxCodAmount: z.number().min(0).max(10_000_000).optional(),
    insideDhakaCharge: z.number().min(0).max(10_000).optional(),
    outsideDhakaCharge: z.number().min(0).max(10_000).optional(),
    taxPercentage: z.number().min(0).max(100).optional(),
    autoCancel: z.boolean().optional(),
    autoCancelHours: z.number().int().min(1).max(720).optional(),
});
