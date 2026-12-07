import { Request, Response, NextFunction } from 'express';
import Product from '../models/Product.model.js';
import { ApiError } from '../utils/ApiError.js';
import { successResponse } from '../utils/ApiResponse.js';
import cloudinary from '../config/cloudinary.js';
import Category from '../models/Category.model.js';
import { escapeRegex, MAX_SEARCH_LENGTH, oneOf, paginationMeta, parsePagination, searchRegex } from '../utils/query.js';

function extractUploadedUrls(files: Express.Multer.File[] | undefined): string[] {
    if (!files || files.length === 0) return [];
    return files.map((f: any) => f.path || f.secure_url || f.location || '').filter(Boolean);
}


function parseExistingImages(raw: any): string[] {
    if (!raw) return [];

    // Already a proper array of strings
    if (Array.isArray(raw)) {
        return raw.flatMap((item: any) => {
            if (typeof item === 'string') {
                if (item.startsWith('[')) {
                    try { return JSON.parse(item) as string[]; } catch { return [item]; }
                }
                return [item];
            }
            return [];
        }).filter((s: string) => s && s.startsWith('http'));
    }

    // Single string value
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                return Array.isArray(parsed) ? parsed.flat(Infinity).filter((s: any) => typeof s === 'string' && s.startsWith('http')) : [];
            } catch {
                return trimmed.startsWith('http') ? [trimmed] : [];
            }
        }
        return trimmed.startsWith('http') ? [trimmed] : [];
    }

    return [];
}

function extractPublicId(url: string): string | null {
    const m = url.match(/\/upload\/(?:v\d+\/)?(.+?)(?:\.[^./]+)?$/);
    return m ? m[1] : null;
}

/** Category filter from a slug or a name; every part is escaped (unchanged behaviour). */
async function categoryFilter(raw: unknown) {
    if (typeof raw !== 'string' || !raw.trim()) return undefined;
    const categoryParam = raw.trim().slice(0, MAX_SEARCH_LENGTH);
    const categoryDoc = await Category.findOne({ slug: categoryParam.toLowerCase() });
    if (categoryDoc) {
        const name = categoryDoc.name;
        const variants = [...new Set([
            name,
            name.replace(/&/g, 'and'),
            name.replace(/\band\b/gi, '&'),
        ])].map(escapeRegex);
        return { $regex: new RegExp(`^(${variants.join('|')})$`, 'i') };
    }
    const readable = categoryParam.replace(/-/g, ' ');
    return { $regex: new RegExp(`^(${escapeRegex(categoryParam)}|${escapeRegex(readable)})$`, 'i') };
}

const SORTS: Record<string, Record<string, 1 | -1>> = {
    price: { price: 1 },
    '-price': { price: -1 },
    '-createdAt': { createdAt: -1 },
};

/**
 * Public catalogue (HIGH-13): active products only (the old `?admin` flag is
 * ignored), literal search of at most 100 characters, 1–100 items per page,
 * sort from an allow-list. Admins use GET /products/admin/all (HIGH-12).
 */
export const getAllProducts = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 12, maxLimit: 100 });
        const filter: any = { isActive: true };

        const category = await categoryFilter(req.query.category);
        if (category) filter.category = category;

        const search = searchRegex(req.query.search);
        if (search) filter.name = search;

        const sort = SORTS[req.query.sort as string] ?? { createdAt: -1 };

        const [products, total] = await Promise.all([
            Product.find(filter).sort(sort).skip(skip).limit(limit),
            Product.countDocuments(filter),
        ]);

        successResponse(res, { products, pagination: paginationMeta(page, limit, total) });
    } catch (error) {
        next(error);
    }
};

/**
 * Admin product list (HIGH-12): hidden products included, server-side
 * pagination (1–200), literal search on name or category,
 * `status=active|hidden|all` and a category filter. `counts` feeds the
 * Active / Hidden / All filter.
 */
export const getAdminProducts = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 200 });
        const status = oneOf(req.query.status, ['active', 'hidden', 'all'] as const) ?? 'all';

        const base: any = {};
        const category = await categoryFilter(req.query.category);
        if (category) base.category = category;
        const search = searchRegex(req.query.search);
        if (search) base.$or = [{ name: search }, { category: search }];

        const filter: any = { ...base };
        if (status === 'active') filter.isActive = true;
        if (status === 'hidden') filter.isActive = false;

        const [products, total, all, active] = await Promise.all([
            Product.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
            Product.countDocuments(filter),
            Product.countDocuments(base),
            Product.countDocuments({ ...base, isActive: true }),
        ]);

        successResponse(res, {
            products,
            pagination: paginationMeta(page, limit, total),
            counts: { all, active, hidden: all - active },
        });
    } catch (error) {
        next(error);
    }
};

/** Hidden products are "not found" to the public; admins still get them (D-10). */
export const getProductById = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const product = await Product.findById(req.params.id);
        const isAdmin = Boolean((req as any).admin);
        if (!product || (!product.isActive && !isAdmin)) throw new ApiError(404, 'Product not found');
        successResponse(res, { product });
    } catch (error) {
        next(error);
    }
};

export const createProduct = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const uploadedImages = extractUploadedUrls(req.files as Express.Multer.File[]);

        if (uploadedImages.length === 0) {
            throw new ApiError(400, 'At least one product image is required');
        }

        const price = Number(req.body.price);
        const stock = Number(req.body.stock);
        const originalPrice = req.body.originalPrice ? Number(req.body.originalPrice) : undefined;

        if (!req.body.name?.trim()) throw new ApiError(400, 'Product name is required');
        if (!req.body.description?.trim()) throw new ApiError(400, 'Description is required');
        if (!req.body.category?.trim()) throw new ApiError(400, 'Category is required');
        if (isNaN(price) || price < 0) throw new ApiError(400, 'Valid price is required');
        if (isNaN(stock) || stock < 0) throw new ApiError(400, 'Valid stock is required');

        const product = await Product.create({
            ...req.body,
            price,
            originalPrice,
            stock,
            images: uploadedImages,
        });

        successResponse(res, { product }, 'Product created successfully', 201);
    } catch (error) {
        next(error);
    }
};

export const updateProduct = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const product = await Product.findById(req.params.id);
        if (!product) throw new ApiError(404, 'Product not found');

        const newImages = extractUploadedUrls(req.files as Express.Multer.File[]);
        const existingImages = parseExistingImages(req.body.existingImages);
        const images = [...existingImages, ...newImages];

        const removedImages = product.images.filter(
            (url) => !existingImages.includes(url)
        );
        if (removedImages.length > 0) {
            await Promise.allSettled(
                removedImages.map(async (url) => {
                    const publicId = extractPublicId(url);
                    if (publicId) {
                        try {
                            await cloudinary.uploader.destroy(publicId);
                        } catch (e) {
                            console.warn('[Cloudinary] delete failed:', publicId, e);
                        }
                    }
                })
            );
        }
        // ─────────────────────────────────────────────────────────────────────

        const updateData: any = {
            ...req.body,
            images: images.length > 0 ? images : product.images,
        };

        if (req.body.price !== undefined) {
            const price = Number(req.body.price);
            if (isNaN(price) || price < 0) throw new ApiError(400, 'Valid price is required');
            updateData.price = price;
        }
        if (req.body.originalPrice !== undefined) {
            updateData.originalPrice = req.body.originalPrice
                ? Number(req.body.originalPrice)
                : undefined;
        }
        if (req.body.stock !== undefined) {
            const stock = Number(req.body.stock);
            if (isNaN(stock) || stock < 0) throw new ApiError(400, 'Valid stock is required');
            updateData.stock = stock;
        }

        delete updateData.existingImages;

        const updated = await Product.findByIdAndUpdate(
            req.params.id,
            updateData,
            { new: true, runValidators: true }
        );
        successResponse(res, { product: updated }, 'Product updated successfully');
    } catch (error) {
        next(error);
    }
};


export const deleteProduct = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const product = await Product.findByIdAndDelete(req.params.id);
        if (!product) throw new ApiError(404, 'Product not found');
        successResponse(res, null, 'Product deleted successfully');
    } catch (error) {
        next(error);
    }
};

export const toggleProductStatus = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const product = await Product.findById(req.params.id);
        if (!product) throw new ApiError(404, 'Product not found');
        product.isActive = !product.isActive;
        await product.save();
        successResponse(res, { product }, 'Product status updated');
    } catch (error) {
        next(error);
    }
};

export const getLowStockProducts = async (req: Request, res: Response, next: NextFunction) => {
    try {
        // Every product at or below its own threshold, INCLUDING out-of-stock
        // ones (HIGH-08). Each item carries isLowStock / isOutOfStock. The
        // dashboard's lowStockProducts count is unchanged (stock > 0).
        const products = await Product.find({
            $expr: { $lte: ['$stock', '$lowStockThreshold'] },
        }).sort({ stock: 1 });
        successResponse(res, {
            products: products.map((p) => p.toObject({ virtuals: true })),
        });
    } catch (error) {
        next(error);
    }
};