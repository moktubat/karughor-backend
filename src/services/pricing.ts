/**
 * Order pricing rules (HIGH-10). One function, used for every new order, so
 * the server — never the browser — decides what the customer pays.
 *
 * - Tax is a percentage of the goods subtotal (delivery is not taxed),
 *   rounded to the nearest whole taka.
 * - total = subtotal + delivery + tax − discount
 *
 * Keep in sync with karughor/src/lib/pricing.ts (display only).
 */
export function priceOrder(input: { subtotal: number; deliveryCharge: number; taxPercentage?: number; discount?: number }) {
    const taxPercentage = Math.min(Math.max(input.taxPercentage ?? 0, 0), 100);
    const tax = Math.round((input.subtotal * taxPercentage) / 100);
    const discount = input.discount ?? 0;
    return { subtotal: input.subtotal, deliveryCharge: input.deliveryCharge, taxPercentage, tax, discount, total: input.subtotal + input.deliveryCharge + tax - discount };
}
