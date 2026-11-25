import mongoose from 'mongoose';
import Order, { IOrder, OrderStatus, ORDER_TRANSITIONS } from '../models/Order.model.js';
import Settings from '../models/Settings.model.js';
import Counter from '../models/Counter.model.js';
import { ApiError } from '../utils/ApiError.js';
import { sendMail } from '../config/email.js';
import { orderConfirmationTemplate } from '../utils/emailTemplates.js';
import { reserveStock, restoreOrderStock, LineItem } from './inventory.service.js';
import { priceOrder } from './pricing.js';

/**
 * Order business logic (HIGH-04). Controllers only translate HTTP <-> these
 * functions; every rule about placing, cancelling and progressing orders is
 * here.
 */

export const CANCEL_WINDOW_MS = 60 * 60 * 1000; // customers may cancel within 60 minutes

export type CheckoutCustomer = {
    name: string;
    phone: string;
    email?: string;
    address: { street: string; area: string; city: string; deliveryLocation: 'inside_dhaka' | 'outside_dhaka' };
};

/**
 * Runs `fn` in a MongoDB transaction and retries it on transient errors such
 * as write conflicts between simultaneous checkouts (MED-19). Errors thrown by
 * `fn` itself (e.g. ApiError) abort the transaction and are re-thrown.
 */
export async function runInTransaction<T>(fn: (session: mongoose.ClientSession) => Promise<T>): Promise<T> {
    const session = await mongoose.startSession();
    try {
        let result!: T;
        await session.withTransaction(async () => {
            result = await fn(session);
        });
        return result;
    } finally {
        await session.endSession();
    }
}

async function nextOrderNumber(session: mongoose.ClientSession): Promise<string> {
    const counter = await Counter.findOneAndUpdate(
        { _id: 'orderNumber' },
        { $inc: { seq: 1 } },
        { upsert: true, new: true, session },
    );
    return `ORD-${String(counter!.seq).padStart(5, '0')}`;
}

export async function placeOrder(input: {
    customer: CheckoutCustomer;
    items: LineItem[];
    notes?: string;
    userId?: mongoose.Types.ObjectId | null;
}): Promise<IOrder> {
    const { customer, items, notes, userId } = input;
    let lines: Awaited<ReturnType<typeof reserveStock>> = [];
    let deliveryCharge = 0;
    let subtotal = 0;
    let total = 0;
    let tax = 0;
    const order = await runInTransaction(async (session) => {
        const settings = await Settings.findOne().session(session);
        deliveryCharge =
            customer.address.deliveryLocation === 'inside_dhaka'
                ? (settings?.insideDhakaCharge ?? 70)
                : (settings?.outsideDhakaCharge ?? 120);

        // HIGH-09 / D-8: COD is the only payment method, so COD off = store closed.
        if (settings && settings.codEnabled === false) {
            throw new ApiError(409, 'We are not taking orders right now. Please try again later.');
        }

        lines = await reserveStock(items, session);
        subtotal = lines.reduce((sum, l) => sum + l.subtotal, 0);
        const priced = priceOrder({ subtotal, deliveryCharge, taxPercentage: settings?.taxPercentage ?? 0 });
        tax = priced.tax;
        total = priced.total;

        // HIGH-09: maximum cash-on-delivery amount (0 = no limit). Checked on the
        // final total; the stock reserved above is rolled back with the transaction.
        const maxCod = settings?.maxCodAmount ?? 0;
        if (maxCod > 0 && total > maxCod) {
            throw new ApiError(400, `Cash on delivery is available for orders up to ৳${maxCod}. Please reduce your order.`);
        }

        const orderNumber = await nextOrderNumber(session);
        const [created] = await Order.create(
            [{
                orderNumber,
                // Built field by field; userId comes ONLY from the authenticated
                // user and is set last, so the body can never choose it (HIGH-07).
                customer: {
                    name: customer.name,
                    phone: customer.phone,
                    email: customer.email || undefined,
                    address: {
                        street: customer.address.street,
                        area: customer.address.area,
                        city: customer.address.city,
                        deliveryLocation: customer.address.deliveryLocation,
                    },
                    userId: userId || null,
                },
                items: lines,
                subtotal,
                deliveryCharge,
                tax,
                taxPercentage: settings?.taxPercentage ?? 0,
                discount: 0,
                total,
                customerNotes: notes,
                statusHistory: [{ status: 'new', timestamp: new Date() }],
            }],
            { session },
        );
        return created;
    });

    if (customer.email) {
        sendMail({
            to: customer.email,
            subject: `✅ Order Confirmed — ${order.orderNumber} | Karughor`,
            html: orderConfirmationTemplate({
                customerName: customer.name,
                orderNumber: order.orderNumber,
                items: lines.map((i) => ({ productName: i.productName, quantity: i.quantity, price: i.price, subtotal: i.subtotal })),
                subtotal,
                deliveryCharge,
                tax,
                total,
                deliveryLocation: customer.address.deliveryLocation,
                address: { street: customer.address.street, area: customer.address.area, city: customer.address.city },
                customerNotes: notes,
            }),
        }).catch(() => { });
    }
    return order;
}

// ── Order lifecycle (HIGH-05, HIGH-06, LOW-14) ────────────────────────────────

const TIMESTAMP_FIELD: Partial<Record<OrderStatus, keyof IOrder>> = {
    confirmed: 'confirmedAt',
    shipped: 'shippedAt',
    delivered: 'deliveredAt',
    cancelled: 'cancelledAt',
    returned: 'returnedAt',
};

export type TransitionOptions = {
    note?: string;
    /** Only for "returned": put the items back into stock (admin's choice, D-3). */
    restock?: boolean;
    /** Extra checks for the caller (e.g. customer ownership), run inside the transaction. */
    guard?: (order: IOrder) => void;
};

/**
 * Moves an order to `to` if ORDER_TRANSITIONS allows it.
 * - Same status or a disallowed move → 409, nothing changes.
 * - The status is changed with a conditional update on the status we read, in
 *   a transaction: of two simultaneous changes only one can succeed; the other
 *   gets 409 (no duplicate cancellations, no duplicate history entries).
 * - cancelled → stock restored; returned → restored only if `restock` is true.
 *   Restoring is guarded by order.stockRestored, so it happens at most once.
 */
export async function transitionOrder(orderId: string, to: OrderStatus, opts: TransitionOptions = {}): Promise<IOrder> {
    return runInTransaction(async (session) => {
        const order = await Order.findById(orderId).session(session);
        if (!order) throw new ApiError(404, 'Order not found');
        opts.guard?.(order);

        const from = order.status;
        if (from === to) throw new ApiError(409, `Order is already "${to}"`);
        if (!(ORDER_TRANSITIONS[from] ?? []).includes(to)) {
            throw new ApiError(409, `Cannot change an order from "${from}" to "${to}"`);
        }
        if (opts.restock && to !== 'returned') throw new ApiError(400, 'restock is only valid for returns');

        const now = new Date();
        const $set: Record<string, unknown> = { status: to };
        const tsField = TIMESTAMP_FIELD[to];
        if (tsField) $set[tsField as string] = now;
        if (to === 'delivered') $set.paymentStatus = 'collected';

        const updated = await Order.findOneAndUpdate(
            { _id: order._id, status: from },
            { $set, $push: { statusHistory: { status: to, timestamp: now, note: opts.note } } },
            { session, new: true },
        );
        if (!updated) throw new ApiError(409, 'This order was just changed by someone else. Please reload and try again.');

        if (to === 'cancelled' || (to === 'returned' && opts.restock)) {
            await recordRestock(updated, session, to === 'cancelled' ? 'Stock restored (cancellation)' : 'Stock restored (return)');
        }
        return (await Order.findById(order._id).session(session))!;
    });
}

async function recordRestock(order: IOrder, session: mongoose.ClientSession, note: string) {
    const { restored, missingProducts } = await restoreOrderStock(order, session);
    if (!restored) return false;
    const detail = missingProducts.length ? `${note}; not restocked (product deleted): ${missingProducts.join(', ')}` : note;
    await Order.updateOne(
        { _id: order._id },
        { $push: { statusHistory: { status: 'restocked', timestamp: new Date(), note: detail } } },
        { session },
    );
    return true;
}

/**
 * LOW-14 / D-3: the admin decides after a return whether the goods go back to
 * stock. Allowed once per order; 409 if the order is not returned or was
 * already restocked.
 */
export async function restockReturnedOrder(orderId: string, note?: string): Promise<IOrder> {
    return runInTransaction(async (session) => {
        const order = await Order.findById(orderId).session(session);
        if (!order) throw new ApiError(404, 'Order not found');
        if (order.status !== 'returned') throw new ApiError(409, 'Only returned orders can be restocked');
        const done = await recordRestock(order, session, note ? `Stock restored (return): ${note}` : 'Stock restored (return)');
        if (!done) throw new ApiError(409, 'Stock for this order has already been restored');
        return (await Order.findById(order._id).session(session))!;
    });
}

/** Customer cancellation: own orders only, new/confirmed, within the window. */
export async function cancelByCustomer(orderId: string, userId: mongoose.Types.ObjectId): Promise<IOrder> {
    return transitionOrder(orderId, 'cancelled', {
        note: 'Cancelled by customer',
        guard: (order) => {
            // CRIT-02: account id only (no phone matching). A non-owner gets the
            // same 404 as a missing order so the response does not confirm it exists.
            const ownsById = !!order.customer.userId && order.customer.userId.toString() === userId.toString();
            if (!ownsById) throw new ApiError(404, 'Order not found');
            if (!['new', 'confirmed'].includes(order.status)) {
                throw new ApiError(400, `Cannot cancel an order that is already "${order.status}". Please contact support.`);
            }
            const placedAt = new Date(order.orderDate || (order as any).createdAt).getTime();
            if (Date.now() - placedAt > CANCEL_WINDOW_MS) {
                throw new ApiError(400, 'Cancellation window has expired. Orders can only be cancelled within 60 minutes of placing.');
            }
        },
    });
}

/** Admin status change (validated by updateOrderStatusSchema). */
export async function updateStatus(orderId: string, status: OrderStatus, note?: string, restock?: boolean): Promise<IOrder> {
    return transitionOrder(orderId, status, { note, restock });
}
