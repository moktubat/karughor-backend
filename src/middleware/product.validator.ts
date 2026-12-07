import { z } from 'zod';

// These schemas run AFTER multer (multipart form data), so every value arrives
// as a string: numbers use z.coerce and booleans are pre-processed. Unknown
// fields (e.g. images, _id, createdAt) are stripped by validate() (HIGH-07).

// '' means "no original price"; the controller turns it into undefined.
const optionalPrice = z.union([z.literal(''), z.coerce.number().min(0, 'Original price must be positive')]).optional();

const booleanField = z.preprocess((val) => val === 'true' || val === true, z.boolean());

export const createProductSchema = z.object({
    name: z.string().trim().min(1, 'Product name is required').max(200),
    description: z.string().trim().min(1, 'Description is required').max(10000),
    category: z.string().trim().min(1, 'Category is required').max(100),
    brand: z.string().max(100).optional(),
    price: z.coerce.number().min(0, 'Price must be positive'),
    originalPrice: optionalPrice,
    stock: z.coerce.number().int('Stock must be a whole number').min(0, 'Stock cannot be negative'),
    lowStockThreshold: z.coerce.number().int().min(0).default(10),
    isActive: booleanField.default(true),
    specifications: z.record(z.string(), z.string()).optional(),
    inTheBox: z.array(z.string()).optional(),
    systemRequirements: z.array(z.string()).optional()
});

export const updateProductSchema = z.object({
    name: z.string().trim().min(1, 'Product name is required').max(200).optional(),
    description: z.string().trim().min(1, 'Description is required').max(10000).optional(),
    category: z.string().trim().min(1, 'Category is required').max(100).optional(),
    brand: z.string().max(100).optional(),
    price: z.coerce.number().min(0, 'Price must be positive').optional(),
    originalPrice: optionalPrice,
    stock: z.coerce.number().int('Stock must be a whole number').min(0, 'Stock cannot be negative').optional(),
    lowStockThreshold: z.coerce.number().int().min(0).optional(),
    isActive: booleanField.optional(),
    specifications: z.record(z.string(), z.string()).optional(),
    inTheBox: z.array(z.string()).optional(),
    systemRequirements: z.array(z.string()).optional(),
    // URLs of images to keep, sent by the admin form as a JSON string.
    existingImages: z.union([z.string(), z.array(z.string())]).optional()
});
