/**
 * READ-ONLY impact report for CRIT-01 (public order reads) and CRIT-02
 * (order ownership by phone). Prints aggregate COUNTS only — never names,
 * phones, emails, addresses or ids.
 *
 * Safety:
 *   - uses the raw driver with no models, so no indexes or collections are
 *     created; only find() with projections and countDocuments() are issued;
 *   - the connection URI is read from the environment and never printed.
 *
 * Run (from karughor-backend):  npx tsx scripts/readonly/crit-01-02-impact.ts
 */
import 'dotenv/config';
import mongoose from 'mongoose';

const normalisePhone = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    let d = raw.replace(/\D/g, '');
    if (d.startsWith('880')) d = '0' + d.slice(3);
    else if (d.length === 10 && d.startsWith('1')) d = '0' + d;
    return /^01\d{9}$/.test(d) ? d : null;
};

async function main() {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error('MONGODB_URI is not set');

    const client = new mongoose.mongo.MongoClient(uri, { readPreference: 'secondaryPreferred', appName: 'karughor-readonly-impact' });
    await client.connect();
    try {
        const db = client.db();
        const orders = db.collection('orders');
        const users = db.collection('users');

        const [totalOrders, ordersWithUser, ordersWithEmail, totalUsers] = await Promise.all([
            orders.countDocuments({}),
            orders.countDocuments({ 'customer.userId': { $type: 'objectId' } }),
            orders.countDocuments({ 'customer.email': { $type: 'string', $ne: '' } }),
            users.countDocuments({}),
        ]);

        const userRows = await users.find({}, { projection: { phone: 1, createdAt: 1 } }).toArray();
        const exact = new Map<string, { id: string; createdAt?: Date }>();
        const normalised = new Map<string, string[]>();
        for (const u of userRows) {
            if (typeof u.phone === 'string') exact.set(u.phone, { id: String(u._id), createdAt: u.createdAt });
            const n = normalisePhone(u.phone);
            if (n) normalised.set(n, [...(normalised.get(n) ?? []), String(u._id)]);
        }
        const usersSharingNormalisedPhone = [...normalised.values()].filter((ids) => ids.length > 1).length;

        const orderRows = await orders
            .find({}, { projection: { 'customer.userId': 1, 'customer.phone': 1, status: 1, createdAt: 1, orderDate: 1 } })
            .toArray();

        let guestExactMatch = 0;
        let guestExactBeforeSignup = 0;
        let guestExactAfterSignup = 0;
        let guestNormalisedOnly = 0;
        let ownedButVisibleToAnotherUser = 0;
        const affectedUsers = new Set<string>();
        const statusOfHidden: Record<string, number> = {};
        let hiddenLast90d = 0;
        const since90d = Date.now() - 90 * 24 * 3600 * 1000;

        for (const o of orderRows) {
            const phone = o.customer?.phone;
            const ownerId = o.customer?.userId ? String(o.customer.userId) : null;
            const placedAt = new Date(o.orderDate ?? o.createdAt ?? 0).getTime();
            const match = typeof phone === 'string' ? exact.get(phone) : undefined;

            if (!ownerId) {
                if (match) {
                    guestExactMatch++;
                    affectedUsers.add(match.id);
                    statusOfHidden[o.status ?? 'unknown'] = (statusOfHidden[o.status ?? 'unknown'] ?? 0) + 1;
                    if (placedAt >= since90d) hiddenLast90d++;
                    if (match.createdAt && placedAt < new Date(match.createdAt).getTime()) guestExactBeforeSignup++;
                    else guestExactAfterSignup++;
                } else {
                    const n = normalisePhone(phone);
                    if (n && normalised.has(n)) guestNormalisedOnly++;
                }
            } else if (match && match.id !== ownerId) {
                // Owned by account A but A's order phone equals account B's phone,
                // so B can currently see / cancel it via phone matching.
                ownedButVisibleToAnotherUser++;
            }
        }

        const report = {
            generatedAt: new Date().toISOString(),
            crit01: {
                totalOrdersReadableWithoutLogin: totalOrders,
                ordersContainingEmail: ordersWithEmail,
                note: 'Every order is readable by id without auth today; the frontend never calls GET /orders/:id.',
            },
            crit02: {
                totalUsers,
                ordersWithUserId: ordersWithUser,
                guestOrders: totalOrders - ordersWithUser,
                guestOrdersVisibleViaExactPhoneMatch_hiddenAfterFix: guestExactMatch,
                ofWhich_placedBeforeTheAccountWasCreated: guestExactBeforeSignup,
                ofWhich_placedAfterTheAccountWasCreated: guestExactAfterSignup,
                ofWhich_placedInLast90Days: hiddenLast90d,
                hiddenOrdersByStatus: statusOfHidden,
                distinctAccountsLosingAtLeastOneOrder: affectedUsers.size,
                accountOwnedOrdersCurrentlyVisibleToADifferentAccount: ownedButVisibleToAnotherUser,
                guestOrdersMatchingOnlyAfterPhoneNormalisation: guestNormalisedOnly,
                accountsSharingANormalisedPhone_CRIT03Risk: usersSharingNormalisedPhone,
            },
        };
        console.log(JSON.stringify(report, null, 2));
    } finally {
        await client.close();
    }
}

main().catch((e) => {
    // Print only the error class/message, never the URI.
    console.error('Impact report failed:', e?.name, String(e?.message ?? '').replace(/mongodb(\+srv)?:\/\/\S+/g, '<uri>'));
    process.exit(1);
});
