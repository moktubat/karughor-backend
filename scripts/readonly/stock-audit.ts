/**
 * READ-ONLY stock audit (D-7, HIGH-06). Never writes.
 *
 * Reports product stock and order facts that point to past double-restocks
 * or other inventory discrepancies. Output contains product names, stock
 * figures, order numbers and statuses only — NO customer name, phone, email or
 * address.
 *
 * Safety: raw driver, no models (so no index or collection creation), only
 * find() with projections; the connection URI is never printed.
 *
 * Detection rules (the old code restocked on EVERY transition to "cancelled"
 * and never on "returned"):
 *   R1 repeated cancellation — an order has >1 "cancelled" history entry:
 *      each extra entry restocked its items again  → stock inflated.
 *   R2 reopened after cancellation — history has "cancelled" but the current
 *      status is not cancelled: items were restocked yet the order went on
 *      → stock inflated by one restock per cancellation.
 *   R3 returned, never restocked — status "returned": goods may be back on
 *      the shelf but stock was not increased → stock possibly understated
 *      (admin decision, not an error).
 *   R4 impossible stock — negative or non-integer.
 *   R5 orphaned order lines — order items whose product no longer exists.
 *   R6 cancelled without a cancellation entry — status cancelled but no
 *      "cancelled" in history (cannot tell whether it was restocked).
 *
 * Run (from karughor-backend): npx tsx scripts/readonly/stock-audit.ts
 */
import 'dotenv/config';
import mongoose from 'mongoose';

type Item = { productId?: mongoose.Types.ObjectId; productName?: string; quantity?: number };

async function main() {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error('MONGODB_URI is not set');
    const client = new mongoose.mongo.MongoClient(uri, { readPreference: 'secondaryPreferred', appName: 'karughor-readonly-stock-audit' });
    await client.connect();
    try {
        const db = client.db();
        const products = await db
            .collection('products')
            .find({}, { projection: { name: 1, category: 1, stock: 1, isActive: 1, lowStockThreshold: 1 } })
            .toArray();
        const orders = await db
            .collection('orders')
            .find({}, { projection: { orderNumber: 1, status: 1, items: 1, statusHistory: 1, createdAt: 1, orderDate: 1 } })
            .toArray();

        const byId = new Map(products.map((p) => [String(p._id), p]));
        const perProduct = new Map<string, { reserved: Record<string, number>; estimatedInflation: number; returnedNotRestocked: number; orders: Set<string> }>();
        const entry = (id: string) => {
            if (!perProduct.has(id)) perProduct.set(id, { reserved: {}, estimatedInflation: 0, returnedNotRestocked: 0, orders: new Set() });
            return perProduct.get(id)!;
        };

        const findings: { rule: string; orderNumber: string; status: string; detail: string; products: string[] }[] = [];
        const orphanLines: { orderNumber: string; productName?: string; quantity?: number }[] = [];

        for (const o of orders) {
            const items: Item[] = o.items ?? [];
            const history: { status?: string }[] = o.statusHistory ?? [];
            const cancels = history.filter((h) => h.status === 'cancelled').length;
            const names = items.map((i) => i.productName ?? String(i.productId));

            for (const it of items) {
                const id = String(it.productId);
                if (!byId.has(id)) {
                    orphanLines.push({ orderNumber: o.orderNumber, productName: it.productName, quantity: it.quantity });
                    continue;
                }
                const e = entry(id);
                e.reserved[o.status] = (e.reserved[o.status] ?? 0) + (it.quantity ?? 0);
            }

            const flag = (rule: string, detail: string, inflationPerItem: number, understated = false) => {
                findings.push({ rule, orderNumber: o.orderNumber, status: o.status, detail, products: names });
                for (const it of items) {
                    const id = String(it.productId);
                    if (!byId.has(id)) continue;
                    const e = entry(id);
                    e.orders.add(o.orderNumber);
                    if (understated) e.returnedNotRestocked += it.quantity ?? 0;
                    else e.estimatedInflation += (it.quantity ?? 0) * inflationPerItem;
                }
            };

            if (o.status === 'cancelled' && cancels > 1) flag('R1 repeated cancellation', `${cancels} cancellation entries`, cancels - 1);
            if (o.status !== 'cancelled' && cancels > 0) flag('R2 reopened after cancellation', `${cancels} cancellation entr${cancels > 1 ? 'ies' : 'y'}, now "${o.status}"`, cancels);
            if (o.status === 'returned') flag('R3 returned, never restocked', 'old code did not restock returns', 0, true);
            if (o.status === 'cancelled' && cancels === 0) findings.push({ rule: 'R6 cancelled without a cancellation entry', orderNumber: o.orderNumber, status: o.status, detail: 'restock state unknown', products: names });
        }

        const productReport = products
            .map((p) => {
                const e = perProduct.get(String(p._id));
                const stock = p.stock;
                const issues: string[] = [];
                if (typeof stock !== 'number' || stock < 0) issues.push('R4 negative or missing stock');
                else if (!Number.isInteger(stock)) issues.push('R4 non-integer stock');
                if (e?.estimatedInflation) issues.push(`possibly inflated by ${e.estimatedInflation}`);
                if (e?.returnedNotRestocked) issues.push(`${e.returnedNotRestocked} returned unit(s) never restocked`);
                return {
                    product: p.name,
                    category: p.category,
                    active: p.isActive !== false,
                    stock,
                    lowStockThreshold: p.lowStockThreshold ?? 10,
                    unitsInOrdersByStatus: e?.reserved ?? {},
                    estimatedInflation: e?.estimatedInflation ?? 0,
                    suggestedStockIfInflationConfirmed: e?.estimatedInflation ? stock - e.estimatedInflation : stock,
                    affectedOrders: e ? [...e.orders] : [],
                    issues,
                };
            })
            .sort((a, b) => b.estimatedInflation - a.estimatedInflation || String(a.product).localeCompare(String(b.product)));

        const statusCounts: Record<string, number> = {};
        for (const o of orders) statusCounts[o.status] = (statusCounts[o.status] ?? 0) + 1;

        console.log(JSON.stringify({
            generatedAt: new Date().toISOString(),
            totals: {
                products: products.length,
                activeProducts: products.filter((p) => p.isActive !== false).length,
                unitsInStock: products.reduce((s, p) => s + (typeof p.stock === 'number' ? p.stock : 0), 0),
                orders: orders.length,
                ordersByStatus: statusCounts,
                productsWithIssues: productReport.filter((p) => p.issues.length).length,
                orderFindings: findings.length,
                orphanedOrderLines: orphanLines.length,
            },
            orderFindings: findings,
            orphanedOrderLines: orphanLines,
            products: productReport,
        }, null, 2));
    } finally {
        await client.close();
    }
}

main().catch((e) => {
    console.error('Stock audit failed:', e?.name, String(e?.message ?? '').replace(/mongodb(\+srv)?:\/\/\S+/g, '<uri>'));
    process.exit(1);
});
