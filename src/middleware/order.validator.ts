import { z } from 'zod';

export const objectIdString = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

// Only the fields listed here reach the controller (validate() strips the
// rest), so e.g. a client-supplied customer.userId is dropped (HIGH-07).
export const createOrderSchema = z.object({
    customer: z.object({
        name: z.string().trim().min(1, 'Customer name is required').max(100),
        phone: z.string().regex(/^[0-9+\-\s()]+$/, 'Invalid phone number').max(20),
        email: z.string().email().max(254).optional().or(z.literal('')),
        address: z.object({
            street: z.string().trim().min(1, 'Street address is required').max(300),
            area: z.string().trim().min(1, 'Area is required').max(100),
            city: z.string().trim().min(1, 'City is required').max(100),
            deliveryLocation: z.enum(['inside_dhaka', 'outside_dhaka'])
        })
    }),
    items: z.array(z.object({
        productId: objectIdString,
        quantity: z.number().int('Quantity must be a whole number').min(1)
    })).min(1, 'At least one item is required').max(100),
    notes: z.string().max(1000).optional()
});

// POST /orders/track (CRIT-01b): both the order number and the phone used at
// checkout are required; neither alone reveals anything.
export const trackOrderSchema = z.object({
    // 4+ digits: the earliest production orders are ORD-0001…ORD-0004.
    orderNumber: z.string().trim().toUpperCase().regex(/^ORD-\d{4,10}$/, 'Enter the order number, e.g. ORD-00012'),
    phone: z.string().trim().min(6, 'Enter the phone number used for the order').max(20).regex(/^[0-9+\-\s()]+$/, 'Invalid phone number'),
});

// Admin status change (HIGH-05). The service decides whether the move is
// allowed; this only checks the shape. restock: for "returned" only (D-3).
export const updateOrderStatusSchema = z.object({
    status: z.enum(['new', 'confirmed', 'shipped', 'delivered', 'cancelled', 'returned']),
    note: z.string().trim().max(500).optional(),
    restock: z.boolean().optional(),
});

export const restockOrderSchema = z.object({
    note: z.string().trim().max(500).optional(),
});
