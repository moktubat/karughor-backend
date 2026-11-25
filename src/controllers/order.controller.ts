import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { createHash, timingSafeEqual } from 'crypto';
import { normalisePhone } from '../utils/phone.js';
import Order from '../models/Order.model.js';
import Product from '../models/Product.model.js';
import Settings from '../models/Settings.model.js';
import { ApiError } from '../utils/ApiError.js';
import { successResponse } from '../utils/ApiResponse.js';
import { sendMail } from '../config/email.js';
import { orderConfirmationTemplate } from '../utils/emailTemplates.js';

// Cancel window: 60 minutes after placing
const CANCEL_WINDOW_MS = 60 * 60 * 1000;

const Counter = mongoose.model(
    'Counter',
    new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } })
);

async function nextOrderNumber(session: mongoose.ClientSession): Promise<string> {
    const counter = await Counter.findOneAndUpdate(
        { _id: 'orderNumber' },
        { $inc: { seq: 1 } },
        { upsert: true, new: true, session }
    );
    return `ORD-${String(counter!.seq).padStart(5, '0')}`;
}

export const createOrder = async (req: Request, res: Response, next: NextFunction) => {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        const { customer, items, notes } = req.body;

        const settings = await Settings.findOne().session(session);
        const deliveryCharge =
            customer.address.deliveryLocation === 'inside_dhaka'
                ? (settings?.insideDhakaCharge ?? 70)
                : (settings?.outsideDhakaCharge ?? 120);

        let subtotal = 0;
        const orderItems: any[] = [];

        for (const item of items) {
            const product = await Product.findById(item.productId).session(session);
            if (!product) throw new ApiError(404, `Product not found: ${item.productId}`);
            if (product.stock < item.quantity) {
                throw new ApiError(400, `Insufficient stock for ${product.name}`);
            }

            const itemSubtotal = product.price * item.quantity;
            subtotal += itemSubtotal;
            orderItems.push({
                productId: product._id,
                productName: product.name,
                productImage: product.images[0] || '',
                price: product.price,
                quantity: item.quantity,
                subtotal: itemSubtotal,
            });

            await Product.findByIdAndUpdate(
                item.productId,
                { $inc: { stock: -item.quantity } },
                { session, new: true }
            );
        }

        const total = subtotal + deliveryCharge;

        const orderNumber = await nextOrderNumber(session);

        const [order] = await Order.create(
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
                    userId: (req as any).user?._id || null,
                },
                items: orderItems,
                subtotal,
                deliveryCharge,
                discount: 0,
                total,
                customerNotes: notes,
                statusHistory: [{ status: 'new', timestamp: new Date() }],
            }],
            { session }
        );

        await session.commitTransaction();

        if (customer.email) {
            sendMail({
                to: customer.email,
                subject: `✅ Order Confirmed — ${orderNumber} | Karughor`,
                html: orderConfirmationTemplate({
                    customerName: customer.name,
                    orderNumber,
                    items: orderItems.map((i: any) => ({
                        productName: i.productName,
                        quantity: i.quantity,
                        price: i.price,
                        subtotal: i.subtotal,
                    })),
                    subtotal,
                    deliveryCharge,
                    total,
                    deliveryLocation: customer.address.deliveryLocation,
                    address: {
                        street: customer.address.street,
                        area: customer.address.area,
                        city: customer.address.city,
                    },
                    customerNotes: notes,
                }),
            }).catch(() => { });
        }

        successResponse(res, { order }, 'Order placed successfully', 201);
    } catch (error) {
        await session.abortTransaction();
        next(error);
    } finally {
        session.endSession();
    }
};

// CRIT-01: full order details (customer name, phone, email, address) are only
// for the admin or the account that owns the order. Everyone else gets the same
// 404 as for a missing order, so the response never confirms an order exists.
export const getOrderById = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const admin = (req as any).admin;
        const user = (req as any).user;
        const order = await Order.findById(req.params.id).populate('items.productId', 'name images');
        const isOwner = !!(user && order?.customer.userId && order.customer.userId.toString() === user._id.toString());
        if (!order || (!admin && !isOwner)) throw new ApiError(404, 'Order not found');
        successResponse(res, { order });
    } catch (error) {
        next(error);
    }
};

export const getUserOrders = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { page = 1, limit = 50 } = req.query as any;
        const user = (req as any).user;
        // CRIT-02: ownership is the account id only. Matching on the (unverified)
        // phone number let anyone who registered someone else's number see their
        // guest orders. Guest orders can be linked later via a verified-phone claim
        // flow (CRIT-04).
        const query = { 'customer.userId': user._id };

        const [orders, total] = await Promise.all([
            Order.find(query)
                .sort({ createdAt: -1 })
                .limit(Number(limit))
                .skip((Number(page) - 1) * Number(limit)),
            Order.countDocuments(query),
        ]);

        successResponse(res, {
            orders,
            pagination: {
                page: Number(page),
                limit: Number(limit),
                total,
                pages: Math.ceil(total / Number(limit)),
            },
        });
    } catch (error) {
        next(error);
    }
};

export const cancelOrderByUser = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const user = (req as any).user;
        const order = await Order.findById(req.params.id);

        if (!order) throw new ApiError(404, 'Order not found');

        // CRIT-02: account id only (no phone matching). A non-owner gets the same
        // 404 as a missing order so the response does not confirm it exists.
        const ownsById =
            !!order.customer.userId &&
            order.customer.userId.toString() === user._id.toString();
        if (!ownsById) throw new ApiError(404, 'Order not found');

        if (!['new', 'confirmed'].includes(order.status)) {
            throw new ApiError(
                400,
                `Cannot cancel an order that is already "${order.status}". Please contact support.`
            );
        }

        const raw = order as any;
        const placedAt = new Date(order.orderDate || raw.createdAt).getTime();
        if (Date.now() - placedAt > CANCEL_WINDOW_MS) {
            throw new ApiError(
                400,
                'Cancellation window has expired. Orders can only be cancelled within 60 minutes of placing.'
            );
        }

        order.status = 'cancelled';
        order.cancelledAt = new Date();
        if (!order.statusHistory) order.statusHistory = [];
        order.statusHistory.push({
            status: 'cancelled',
            timestamp: new Date(),
            note: 'Cancelled by customer',
        });

        for (const item of order.items) {
            await Product.findByIdAndUpdate(item.productId, { $inc: { stock: item.quantity } });
        }

        await order.save();
        successResponse(res, { order }, 'Order cancelled successfully');
    } catch (error) {
        next(error);
    }
};

export const getAllOrders = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { page = 1, limit = 20, status, search } = req.query as any;
        const query: any = {};
        if (status && status !== 'all') query.status = status;
        if (search) {
            query.$or = [
                { orderNumber: { $regex: search, $options: 'i' } },
                { 'customer.name': { $regex: search, $options: 'i' } },
                { 'customer.phone': { $regex: search, $options: 'i' } },
            ];
        }
        const [orders, total] = await Promise.all([
            Order.find(query)
                .sort({ createdAt: -1 })
                .limit(Number(limit))
                .skip((Number(page) - 1) * Number(limit)),
            Order.countDocuments(query),
        ]);
        successResponse(res, {
            orders,
            pagination: {
                page: Number(page),
                limit: Number(limit),
                total,
                pages: Math.ceil(total / Number(limit)),
            },
        });
    } catch (error) {
        next(error);
    }
};

export const updateOrderStatus = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { status, note } = req.body;
        const order = await Order.findById(req.params.id);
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
            for (const item of order.items) {
                await Product.findByIdAndUpdate(item.productId, { $inc: { stock: item.quantity } });
            }
        }

        await order.save();
        successResponse(res, { order }, 'Order status updated');
    } catch (error) {
        next(error);
    }
};
// ── Guest order tracking (CRIT-01b) ───────────────────────────────────────────

const digest = (s: string) => createHash('sha256').update(s).digest();

/**
 * POST /orders/track { orderNumber, phone }
 *
 * Lets a guest check an order's progress without an account. Privacy rules:
 * - both the order number AND the phone used at checkout must match;
 * - unknown order, wrong phone, or no phone on record all return the SAME
 *   404, so the endpoint cannot be used to discover order numbers or phones;
 * - the response is a reduced view with NO personal data: no name, phone,
 *   email, street/area/city, notes, account or order id. Full details stay
 *   behind login (GET /orders/:id, owner or admin only).
 * Rate limits: per IP and per order number (failed lookups) — see routes.
 */
export const trackOrder = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { orderNumber, phone } = req.body as { orderNumber: string; phone: string };
        const order = await Order.findOne({ orderNumber });

        // Compare fixed-length digests in constant time; do the same work when
        // the order does not exist.
        const given = digest(normalisePhone(phone) ?? '');
        const stored = digest(normalisePhone(order?.customer.phone) ?? '\u0000no-order');
        const phoneMatches = timingSafeEqual(given, stored) && !!order;

        res.set('Cache-Control', 'no-store');
        if (!order || !phoneMatches) throw new ApiError(404, 'No order matches that order number and phone number');

        const o = order.toObject() as any;
        successResponse(res, {
            order: {
                orderNumber: o.orderNumber,
                status: o.status,
                placedAt: o.orderDate ?? o.createdAt,
                statusHistory: (o.statusHistory ?? []).map((h: any) => ({ status: h.status, timestamp: h.timestamp })),
                items: o.items.map((i: any) => ({
                    productName: i.productName,
                    productImage: i.productImage,
                    quantity: i.quantity,
                    price: i.price,
                    subtotal: i.subtotal,
                })),
                subtotal: o.subtotal,
                deliveryCharge: o.deliveryCharge,
                discount: o.discount,
                total: o.total,
                paymentMethod: o.paymentMethod,
                paymentStatus: o.paymentStatus,
                deliveryLocation: o.customer?.address?.deliveryLocation,
            },
        });
    } catch (error) {
        next(error);
    }
};
