import type { Broker, Result } from './engine';

export type Trade = Omit<Result, 'profit'> & { market: string; profit?: number };
export const change = 'rise-fall-history';
const memory = new Map<string, Trade[]>();

export function readHistory(key: string): { rows: Trade[]; saved: boolean } {
    if (!key) return { rows: [], saved: true };
    try {
        const stored = localStorage.getItem(key);
        // Older releases shared one ledger. Read the matching subset until this page first saves.
        const legacy = key.replace(/^(forex-5m|volatility-1m)-v1\//, 'rise-fall-v1/');
        if (stored === null && legacy !== key && !memory.has(key)) {
            const { rows, saved } = readHistory(legacy);
            const fiveMinutes = key.startsWith('forex-5m-v1/');
            return { rows: rows.filter(t => (t.interval === 300 || /^XA[UG]USD/.test(t.market)) === fiveMinutes), saved };
        }
        const rows: Trade[] = JSON.parse(stored ?? '[]');
        if (!Array.isArray(rows) || rows.some(t => !t?.id || !Number.isFinite(t.stake) ||
            !Number.isFinite(new Date(t.time * 1000).getTime()) || typeof t.market !== 'string' ||
            !['Rise', 'Fall'].includes(t.side) || (t.profit !== undefined && !Number.isFinite(t.profit))))
            throw new Error('Invalid history');
        return { rows: memory.get(key) ?? rows, saved: !memory.has(key) };
    } catch {
        return { rows: memory.get(key) ?? [], saved: false };
    }
}

export function saveTrade(key: string, trade: Trade) {
    const history = readHistory(key);
    const rows = history.rows.slice();
    const index = rows.findIndex(row => String(row.id) === String(trade.id));
    if (index < 0) rows.unshift(trade);
    else if (trade.profit !== undefined) rows[index] = trade;
    try {
        if (!history.saved) throw new Error('History unavailable');
        localStorage.setItem(key, JSON.stringify(rows));
    } catch {
        memory.set(key, rows);
    }
    window.dispatchEvent(new Event(change));
}

export function clearTrades(key: string, ids: ReadonlySet<number>) {
    if (!key || !ids.size) return 0;
    const { rows, saved } = readHistory(key);
    const keep = rows.filter(t => t.profit === undefined || !ids.has(t.id));
    if (saved) localStorage.setItem(key, JSON.stringify(keep));
    else memory.set(key, keep);
    window.dispatchEvent(new Event(change));
    return rows.length - keep.length;
}

export async function recover(key: string, api: Broker, valid: () => boolean) {
    for (const trade of readHistory(key).rows) {
        if (!valid()) return;
        if (trade.profit !== undefined || Date.now() < (trade.time + (trade.interval ?? 60)) * 1000) continue;
        const reply = await api.send({ proposal_open_contract: 1, contract_id: trade.id });
        if (!valid()) return;
        const c = reply.proposal_open_contract;
        if (!c || String(c.contract_id) !== String(trade.id)) throw new Error('Unavailable contract');
        if (!Number(c.is_sold)) continue;
        if (c.profit == null || c.profit === '' || !Number.isFinite(Number(c.profit))) throw new Error('Missing profit');
        saveTrade(key, { ...trade, brokerExpiry: Number(c.date_expiry), entryPrice: c.entry_spot?.toString(), exitPrice: c.exit_spot?.toString(),
            profit: Number(c.profit), entry: c.entry_spot_time ?? c.entry_tick_time, exit: c.exit_spot_time ?? c.exit_tick_time });
    }
}
