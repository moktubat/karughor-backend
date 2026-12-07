import { ZodError, ZodType } from 'zod';
import { Request, Response, NextFunction } from 'express';

/**
 * Validates req.body against a Zod schema and REPLACES req.body with the
 * parsed result (HIGH-07). Zod object schemas strip unknown keys, so
 * controllers only ever see fields the schema explicitly allows; coercions and
 * defaults declared in the schema are applied too.
 */
export const validate = (schema: ZodType) => {
    return (req: Request, res: Response, next: NextFunction) => {
        const result = schema.safeParse(req.body ?? {});
        if (result.success) {
            req.body = result.data;
            return next();
        }
        return res.status(400).json({
            success: false,
            error: { message: 'Validation failed', details: formatZodError(result.error), statusCode: 400 },
        });
    };
};

const formatZodError = (error: ZodError) =>
    // zod 4: `issues` (zod 3's `errors` alias is gone). Same response shape.
    error.issues.map((err) => ({
        field: err.path.join('.'),
        message: err.message,
    }));
