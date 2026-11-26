import { Request, Response, NextFunction } from 'express';
import { createHash, timingSafeEqual } from 'crypto';
import { normalisePhone } from '../utils/phone.js';
import Order, { ORDER_STATUSES } from '../models/Order.model.js';
import { oneOf, paginationMeta, parsePagination, searchRegex } from '../utils/query.js';
import { ApiError } from '../utils/ApiError.js';
import { successResponse } from '../utils/ApiResponse.js';
import * as orderService from '../services/order.service.js';

// HTTP layer only: business rules live in services/order.service.ts (HIGH-04).

export const createOrder = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { customer, items, notes } = req.body;
        const order = await orderService.placeOrder({ customer, items, notes, userId: (req as any).user?._id });
        successResponse(res, { order }, 'Order placed successfully', 201);
    } catch (error) {
        next(error);
    }
};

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
        const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
        const user = (req as any).user;
        // CRIT-02: ownership is the account id only. Matching on the (unverified)
        // phone number let anyone who registered someone else's number see their
        // guest orders. Guest orders can be linked later via a verified-phone claim
        // flow (CRIT-04).
        const query = { 'customer.userId': user._id };

        const [orders, total] = await Promise.all([
            Order.find(query).sort({ createdAt: -1 }).limit(limit).skip(skip),
            Order.countDocuments(query),
        ]);

        successResponse(res, { orders, pagination: paginationMeta(page, limit, total) });
    } catch (error) {
        next(error);
    }
};

export const cancelOrderByUser = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const order = await orderService.cancelByCustomer(req.params.id, (req as any).user._id);
        successResponse(res, { order }, 'Order cancelled successfully');
    } catch (error) {
        next(error);
    }
};

/**
 * Admin order list (HIGH-13): literal search of at most 100 characters,
 * status from the allow-list, bounded page size. The cap stays at 1000 while
 * the admin pages still download whole collections; MED-20 lowers it.
 */
export const ADMIN_ORDERS_MAX_LIMIT = 1000;

export const getAllOrders = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: ADMIN_ORDERS_MAX_LIMIT });
        const query: any = {};
        const status = oneOf(req.query.status, ORDER_STATUSES);
        if (req.query.status !== undefined && req.query.status !== 'all' && !status) {
            throw new ApiError(400, 'Invalid status');
        }
        if (status) query.status = status;
        const search = searchRegex(req.query.search);
        if (search) {
            query.$or = [
                { orderNumber: search },
                { 'customer.name': search },
                { 'customer.phone': search },
            ];
        }
        const [orders, total] = await Promise.all([
            Order.find(query).sort({ createdAt: -1 }).limit(limit).skip(skip),
            Order.countDocuments(query),
        ]);
        successResponse(res, { orders, pagination: paginationMeta(page, limit, total) });
    } catch (error) {
        next(error);
    }
};

export const updateOrderStatus = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { status, note, restock } = req.body;
        const order = await orderService.updateStatus(req.params.id, status, note, restock);
        successResponse(res, { order }, 'Order status updated');
    } catch (error) {
        next(error);
    }
};

export const restockReturnedOrder = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const order = await orderService.restockReturnedOrder(req.params.id, req.body.note);
        successResponse(res, { order }, 'Stock restored');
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
                tax: o.tax ?? 0,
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
