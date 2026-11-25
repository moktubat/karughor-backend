import mongoose from 'mongoose';
import Order, { IOrder } from '../models/Order.model.js';
import Settings from '../models/Settings.model.js';
import Counter from '../models/Counter.model.js';
import { ApiError } from '../utils/ApiError.js';
import { sendMail } from '../config/email.js';
import { orderConfirmationTemplate } from '../utils/emailTemplates.js';
import { reserveStock, restoreStock, LineItem } from './inventory.service.js';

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
    const session = await mongoose.startSession();
    session.startTransaction();
    let order: IOrder;
    let lines: Awaited<ReturnType<typeof reserveStock>>;
    let deliveryCharge: number;
    let subtotal: number;
    let total: number;
    try {
        const settings = await Settings.findOne().session(session);
        deliveryCharge =
            customer.address.deliveryLocation === 'inside_dhaka'
                ? (settings?.insideDhakaCharge ?? 70)
                : (settings?.outsideDhakaCharge ?? 120);

        lines = await reserveStock(items, session);
        subtotal = lines.reduce((sum, l) => sum + l.subtotal, 0);
        total = subtotal + deliveryCharge;

        const orderNumber = await nextOrderNumber(session);
        [order] = await Order.create(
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
                discount: 0,
                total,
                customerNotes: notes,
                statusHistory: [{ status: 'new', timestamp: new Date() }],
            }],
            { session },
        );
        await session.commitTransaction();
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }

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
                total,
                deliveryLocation: customer.address.deliveryLocation,
                address: { street: customer.address.street, area: customer.address.area, city: customer.address.city },
                customerNotes: notes,
            }),
        }).catch(() => { });
    }
    return order;
}

/** Customer cancellation: own orders only, new/confirmed, within the window. */
export async function cancelByCustomer(orderId: string, userId: mongoose.Types.ObjectId): Promise<IOrder> {
    const order = await Order.findById(orderId);
    if (!order) throw new ApiError(404, 'Order not found');

    // CRIT-02: account id only (no phone matching). A non-owner gets the same
    // 404 as a missing order so the response does not confirm it exists.
    const ownsById = !!order.customer.userId && order.customer.userId.toString() === userId.toString();
    if (!ownsById) throw new ApiError(404, 'Order not found');

    if (!['new', 'confirmed'].includes(order.status)) {
        throw new ApiError(400, `Cannot cancel an order that is already "${order.status}". Please contact support.`);
    }
    const placedAt = new Date(order.orderDate || (order as any).createdAt).getTime();
    if (Date.now() - placedAt > CANCEL_WINDOW_MS) {
        throw new ApiError(400, 'Cancellation window has expired. Orders can only be cancelled within 60 minutes of placing.');
    }

    order.status = 'cancelled';
    order.cancelledAt = new Date();
    if (!order.statusHistory) order.statusHistory = [];
    order.statusHistory.push({ status: 'cancelled', timestamp: new Date(), note: 'Cancelled by customer' });
    await restoreStock(order.items);
    await order.save();
    return order;
}

/** Admin status change. */
export async function updateStatus(orderId: string, status: IOrder['status'], note?: string): Promise<IOrder> {
    const order = await Order.findById(orderId);
    if (!order) throw new ApiError(404, 'Order not found');

    order.status = status;
    if (!order.statusHistory) order.statusHistory = [];
    order.statusHistory.push({ status, timestamp: new Date(), note });

    if (status === 'delivered') {
        order.deliveredAt = new Date();
        order.paymentStatus = 'collected';
    } else if (status === 'confirmed') {
        order.confirmedAt = new Date();
    } else if (status === 'shipped') {
        order.shippedAt = new Date();
    } else if (status === 'cancelled') {
        order.cancelledAt = new Date();
        await restoreStock(order.items);
    }
    await order.save();
    return order;
}
