import { ApiError } from './ApiError.js';

/** Escapes every RegExp metacharacter so user input is matched literally (HIGH-13). */
export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const MAX_SEARCH_LENGTH = 100;

const toInt = (raw: unknown): number | undefined => {
    if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return undefined;
    return Number(raw.trim());
};

/**
 * Bounded pagination from the query string (HIGH-13). Missing or malformed
 * values fall back to the defaults; out-of-range values are clamped, so
 * `limit=100000` returns `maxLimit` items instead of the whole collection.
 */
export function parsePagination(
    query: Record<string, unknown>,
    { defaultLimit, maxLimit, maxPage = 10_000 }: { defaultLimit: number; maxLimit: number; maxPage?: number }
) {
    const page = Math.min(Math.max(toInt(query.page) ?? 1, 1), maxPage);
    const limit = Math.min(Math.max(toInt(query.limit) ?? defaultLimit, 1), maxLimit);
    return { page, limit, skip: (page - 1) * limit };
}

export const paginationMeta = (page: number, limit: number, total: number) => ({
    page,
    limit,
    total,
    pages: Math.ceil(total / limit),
});

/**
 * A literal, case-insensitive "contains" regex for a search box, or undefined
 * when there is no search. Repeated parameters, non-strings and over-long
 * input are rejected with 400 (HIGH-13).
 */
export function searchRegex(raw: unknown): RegExp | undefined {
    if (raw === undefined || raw === '') return undefined;
    if (typeof raw !== 'string') throw new ApiError(400, 'Invalid search');
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (trimmed.length > MAX_SEARCH_LENGTH) {
        throw new ApiError(400, `Search must be at most ${MAX_SEARCH_LENGTH} characters`);
    }
    return new RegExp(escapeRegex(trimmed), 'i');
}

/** Returns the value if it is one of the allowed strings, otherwise undefined. */
export function oneOf<T extends string>(raw: unknown, allowed: readonly T[]): T | undefined {
    return typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? (raw as T) : undefined;
}
