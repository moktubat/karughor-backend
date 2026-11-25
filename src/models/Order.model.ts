import mongoose, { Document, Schema, Types } from 'mongoose';

interface ICustomer {
    userId?: Types.ObjectId;
    name: string;
    phone: string;
    email?: string;
    address: {
        street?: string;
        area?: string;
        city?: string;
        deliveryLocation: 'inside_dhaka' | 'outside_dhaka';
    };
}

interface IOrderItem {
    productId: Types.ObjectId;
    productName?: string;
    productImage?: string;
    price?: number;
    quantity: number;
    subtotal?: number;
}

export const ORDER_STATUSES = ['new', 'confirmed', 'shipped', 'delivered', 'cancelled', 'returned'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface IOrder extends Document {
    orderNumber: string;
    customer: ICustomer;
    items: IOrderItem[];
    subtotal: number;
    deliveryCharge: number;
    /** Tax amount in taka, rounded (HIGH-10). 0 for orders placed before tax existed. */
    tax: number;
    taxPercentage: number;
    discount: number;
    total: number;
    paymentMethod: 'COD';
    paymentStatus: 'pending' | 'collected';
    status: 'new' | 'confirmed' | 'shipped' | 'delivered' | 'cancelled' | 'returned';
    statusHistory?: {
        status: string;
        timestamp: Date;
        note?: string;
    }[];
    orderDate?: Date;
    confirmedAt?: Date;
    shippedAt?: Date;
    deliveredAt?: Date;
    cancelledAt?: Date;
    customerNotes?: string;
    adminNotes?: string;
    isPaid?: boolean;
    returnedAt?: Date;
    /** Stock for this order's items was put back (cancel or restocked return). Set once, atomically (HIGH-06). */
    stockRestored?: boolean;
    stockRestoredAt?: Date;
    /** Statuses the order may move to next (HIGH-05). Virtual. */
    allowedTransitions?: OrderStatus[];
}

const orderSchema: Schema<IOrder> = new mongoose.Schema({
    orderNumber: { type: String, required: true, unique: true },
    customer: {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        name: { type: String, required: true },
        phone: { type: String, required: true },
        email: String,
        address: {
            street: String,
            area: String,
            city: String,
            deliveryLocation: { type: String, enum: ['inside_dhaka', 'outside_dhaka'], required: true }
        }
    },
    items: [{
        productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
        productName: String,
        productImage: String,
        price: Number,
        quantity: { type: Number, required: true, min: 1 },
        subtotal: Number
    }],
    subtotal: { type: Number, required: true },
    deliveryCharge: { type: Number, required: true },
    tax: { type: Number, default: 0, min: 0 },
    taxPercentage: { type: Number, default: 0, min: 0, max: 100 },
    discount: { type: Number, default: 0 },
    total: { type: Number, required: true },
    paymentMethod: { type: String, enum: ['COD'], default: 'COD' },
    paymentStatus: { type: String, enum: ['pending', 'collected'], default: 'pending' },
    status: { type: String, enum: ['new', 'confirmed', 'shipped', 'delivered', 'cancelled', 'returned'], default: 'new' },
    statusHistory: [{
        status: String,
        timestamp: { type: Date, default: Date.now },
        note: String
    }],
    orderDate: { type: Date, default: Date.now },
    confirmedAt: Date,
    shippedAt: Date,
    deliveredAt: Date,
    cancelledAt: Date,
    customerNotes: String,
    adminNotes: String,
    returnedAt: Date,
    stockRestored: { type: Boolean, default: false },
    stockRestoredAt: Date
}, {
    timestamps: true,
    // Virtuals (allowedTransitions, isPaid) are included in API responses.
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
});

// ── Order lifecycle (HIGH-05) ─────────────────────────────────────────────────
// The single source of truth for which status may follow which. cancelled and
// returned are final.
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
    new: ['confirmed', 'cancelled'],
    confirmed: ['shipped', 'cancelled'],
    shipped: ['delivered', 'returned'],
    delivered: ['returned'],
    cancelled: [],
    returned: [],
};

orderSchema.virtual('allowedTransitions').get(function (this: IOrder) {
    return ORDER_TRANSITIONS[this.status] ?? [];
});

// Virtual field
orderSchema.virtual('isPaid').get(function (this: IOrder) {
    return this.status === 'delivered';
});

orderSchema.index({ status: 1, orderDate: -1 });
orderSchema.index({ 'customer.phone': 1 });
orderSchema.index({ 'customer.userId': 1 });
orderSchema.index({ orderNumber: 1 });

export default mongoose.model<IOrder>('Order', orderSchema);
