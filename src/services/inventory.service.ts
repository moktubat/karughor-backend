import mongoose from 'mongoose';
import Product from '../models/Product.model.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Inventory operations (HIGH-04). All stock changes go through here so the
 * rules live in one place.
 */

export type LineItem = { productId: string | mongoose.Types.ObjectId; quantity: number };

export type ReservedLine = {
    productId: mongoose.Types.ObjectId;
    productName: string;
    productImage: string;
    price: number;
    quantity: number;
    subtotal: number;
};

/** Checks availability and decrements stock for every line, inside `session`. */
export async function reserveStock(items: LineItem[], session: mongoose.ClientSession): Promise<ReservedLine[]> {
    const lines: ReservedLine[] = [];
    for (const item of items) {
        const product = await Product.findById(item.productId).session(session);
        if (!product) throw new ApiError(404, `Product not found: ${item.productId}`);
        if (product.stock < item.quantity) {
            throw new ApiError(400, `Insufficient stock for ${product.name}`);
        }
        await Product.findByIdAndUpdate(item.productId, { $inc: { stock: -item.quantity } }, { session, new: true });
        lines.push({
            productId: product._id as mongoose.Types.ObjectId,
            productName: product.name,
            productImage: product.images[0] || '',
            price: product.price,
            quantity: item.quantity,
            subtotal: product.price * item.quantity,
        });
    }
    return lines;
}

/** Puts the quantities of `items` back into stock. */
export async function restoreStock(items: LineItem[], session?: mongoose.ClientSession): Promise<void> {
    for (const item of items) {
        await Product.findByIdAndUpdate(item.productId, { $inc: { stock: item.quantity } }, { session });
    }
}
