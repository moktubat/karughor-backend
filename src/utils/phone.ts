/**
 * Canonical form of a Bangladeshi mobile number for comparisons:
 * digits only, "+880…" / "880…" folded to "0…". Returns null if nothing
 * usable is left. (Stored numbers are not rewritten; see CRIT-03.)
 */
export const normalisePhone = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    let d = raw.replace(/\D/g, '');
    if (d.startsWith('880')) d = '0' + d.slice(3);
    else if (d.length === 10 && d.startsWith('1')) d = '0' + d;
    return d.length >= 6 ? d : null;
};
