import mongoose from 'mongoose';
import Product from '../models/Product.model.js';
import Order, { IOrder } from '../models/Order.model.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Inventory operations (HIGH-04, HIGH-06). Every stock change goes through
 * here.
 *
 * - Reserving stock is ONE conditional update per product:
 *   { _id, isActive: true, stock >= qty } → $inc stock -qty.
 *   Two checkouts can never both take the last unit, stock can never go below
 *   0, and hidden products cannot be bought.
 * - Restoring stock is guarded by the order's `stockRestored` flag, set with a
 *   conditional update, so an order's items go back to stock at most once.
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

/** Same product twice in one cart → one line with the summed quantity. */
export function mergeLines(items: LineItem[]): LineItem[] {
    const byId = new Map<string, LineItem>();
    for (const item of items) {
        const id = String(item.productId);
        const existing = byId.get(id);
        if (existing) existing.quantity += item.quantity;
        else byId.set(id, { productId: id, quantity: item.quantity });
    }
    return [...byId.values()];
}

/** Atomically checks and decrements stock for every line, inside `session`. */
export async function reserveStock(items: LineItem[], session: mongoose.ClientSession): Promise<ReservedLine[]> {
    const lines: ReservedLine[] = [];
    for (const item of mergeLines(items)) {
        const product = await Product.findOneAndUpdate(
            { _id: item.productId, isActive: true, stock: { $gte: item.quantity } },
            { $inc: { stock: -item.quantity } },
            { session, new: true },
        );
        if (!product) {
            // Find out why, for a useful message (read inside the same session).
            const current = await Product.findById(item.productId).session(session);
            if (!current) throw new ApiError(404, `Product not found: ${item.productId}`);
            if (!current.isActive) throw new ApiError(400, `${current.name} is no longer available`);
            throw new ApiError(400, `Insufficient stock for ${current.name}`);
        }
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

/**
 * Puts an order's items back into stock exactly once. Returns false (and does
 * nothing) if the order was already restocked. Lines whose product has been
 * deleted are skipped and reported back so the caller can record them.
 */
export async function restoreOrderStock(
    order: IOrder,
    session: mongoose.ClientSession,
): Promise<{ restored: boolean; missingProducts: string[] }> {
    const claimed = await Order.updateOne(
        { _id: order._id, stockRestored: { $ne: true } },
        { $set: { stockRestored: true, stockRestoredAt: new Date() } },
        { session },
    );
    if (claimed.modifiedCount !== 1) return { restored: false, missingProducts: [] };

    const missingProducts: string[] = [];
    for (const item of order.items) {
        const r = await Product.updateOne({ _id: item.productId }, { $inc: { stock: item.quantity } }, { session });
        if (r.matchedCount === 0) missingProducts.push(item.productName || String(item.productId));
    }
    return { restored: true, missingProducts };
}
