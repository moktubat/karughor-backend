import Order from '../models/Order.model.js';
import Settings from '../models/Settings.model.js';
import { ApiError } from '../utils/ApiError.js';
import { transitionOrder } from '../services/order.service.js';

/**
 * HIGH-11: automatically cancel orders that were never confirmed.
 *
 * Runs only when BOTH are true:
 *   - the admin setting `autoCancel` is on, and
 *   - AUTO_CANCEL_MODE is "live". The default is "dry-run": the job only logs
 *     how many orders it WOULD cancel, so the setting can be checked safely
 *     before it changes anything. "off" disables the job.
 *
 * Only orders still in "new" older than `autoCancelHours` are affected. Each
 * goes through the normal transition (atomic status change, stock restored
 * exactly once), so running the job twice, or alongside an admin, is safe.
 * Logs contain counts and order numbers only — no customer data.
 */
export type AutoCancelMode = 'off' | 'dry-run' | 'live';

export const autoCancelMode = (): AutoCancelMode => {
    const m = (process.env.AUTO_CANCEL_MODE || 'dry-run').toLowerCase();
    return m === 'live' || m === 'off' ? m : 'dry-run';
};

export type AutoCancelResult = {
    mode: AutoCancelMode;
    skipped?: 'job off' | 'setting off';
    hours?: number;
    eligible: string[];
    cancelled: string[];
};

export async function runAutoCancel(opts: { now?: Date; mode?: AutoCancelMode } = {}): Promise<AutoCancelResult> {
    const mode = opts.mode ?? autoCancelMode();
    if (mode === 'off') return { mode, skipped: 'job off', eligible: [], cancelled: [] };

    const settings = await Settings.findOne();
    if (!settings?.autoCancel) return { mode, skipped: 'setting off', eligible: [], cancelled: [] };

    const hours = settings.autoCancelHours;
    const cutoff = new Date((opts.now ?? new Date()).getTime() - hours * 60 * 60 * 1000);
    const candidates = await Order.find(
        { status: 'new', $or: [{ orderDate: { $lt: cutoff } }, { orderDate: { $exists: false }, createdAt: { $lt: cutoff } }] },
        { _id: 1, orderNumber: 1 },
    );
    const eligible = candidates.map((o) => o.orderNumber);
    const cancelled: string[] = [];

    if (mode === 'live') {
        for (const o of candidates) {
            try {
                await transitionOrder(String(o._id), 'cancelled', { note: `Automatically cancelled: not confirmed within ${hours} hours` });
                cancelled.push(o.orderNumber);
            } catch (e) {
                // 409: confirmed or cancelled by someone else meanwhile — leave it.
                if (!(e instanceof ApiError && e.statusCode === 409)) throw e;
            }
        }
    }
    return { mode, hours, eligible, cancelled };
}

/** Starts the periodic job (every 15 minutes, plus once shortly after start). */
export function startAutoCancelScheduler(intervalMs = 15 * 60 * 1000): NodeJS.Timeout | undefined {
    if (autoCancelMode() === 'off') return undefined;
    const tick = async () => {
        try {
            const r = await runAutoCancel();
            if (!r.skipped && (r.eligible.length || r.cancelled.length)) {
                console.log(
                    `[auto-cancel] mode=${r.mode} hours=${r.hours} eligible=${r.eligible.length} cancelled=${r.cancelled.length}` +
                    (r.eligible.length ? ` orders=${(r.mode === 'live' ? r.cancelled : r.eligible).join(',')}` : ''),
                );
            }
        } catch (e: any) {
            console.error('[auto-cancel] run failed:', e?.message);
        }
    };
    setTimeout(tick, 30_000).unref();
    const timer = setInterval(tick, intervalMs);
    timer.unref();
    return timer;
}
