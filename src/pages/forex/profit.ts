export const names = ['Daily', 'Weekly', 'Monthly'] as const;
export type Settlement = { profit: number; time: number };
type Ledger = Record<string, Settlement | null>;
type Contract = { contract_id: number | string; is_sold: number | boolean; profit: number | string; sell_time: number };
type Broker = { send: (body: object) => Promise<{ proposal_open_contract?: Contract }> };

export function periodsAt(now: number) {
    const d = new Date(now);
    const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    return [day, day - ((d.getUTCDay() + 6) % 7) * 86400000, Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)];
}

export function totals(ledger: Ledger, now: number, precision: number) {
    const scale = 10 ** precision;
    return periodsAt(now).map(start => Object.values(ledger).reduce((sum, trade) =>
        trade && trade.time >= start && trade.time <= now ? sum + Math.round(trade.profit * scale) : sum, 0) / scale);
}

export function reached(values: number[], goals: number[]) {
    return names.find((_, i) => goals[i] > 0 && values[i] >= goals[i]);
}

function read(key: string): Ledger {
    const ledger = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!ledger || Array.isArray(ledger) || typeof ledger !== 'object') throw new Error('Invalid ledger');
    for (const [id, trade] of Object.entries(ledger as Ledger)) {
        if (!/^\d+$/.test(id) || (trade !== null && (!Number.isFinite(trade.profit) || !Number.isFinite(trade.time))))
            throw new Error('Invalid contract record');
    }
    return ledger;
}

export function saveContract(key: string, id: number | string) {
    if (!/^\d+$/.test(String(id))) throw new Error('Missing contract ID');
    const ledger = read(key);
    ledger[id] ??= null;
    localStorage.setItem(key, JSON.stringify(ledger));
}

export function progress(key: string, precision: number) {
    const ledger = read(key);
    return { values: totals(ledger, Date.now(), precision), pending: Object.values(ledger).filter(t => !t).length };
}

export async function reconcile(key: string, api: Broker, valid: () => boolean) {
    const ids = Object.entries(read(key)).filter(([, value]) => !value).map(([id]) => id);
    for (const id of ids) {
        if (!valid()) return;
        let timer: ReturnType<typeof setTimeout>;
        try {
            const response = await Promise.race([
                api.send({ proposal_open_contract: 1, contract_id: Number(id) }),
                new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Timeout')), 10000); }),
            ]);
            if (!valid()) return;
            const c = response.proposal_open_contract;
            if (!c || String(c.contract_id) !== id) throw new Error('Missing contract');
            if (!Number(c.is_sold)) continue;
            if (!Number.isFinite(Number(c.profit)) || c.profit == null || c.profit === '' || !(Number(c.sell_time) > 0))
                throw new Error('Missing settlement');
            const ledger = read(key);
            ledger[id] = { profit: Number(c.profit), time: Number(c.sell_time) * 1000 };
            const cutoff = Math.min(...periodsAt(Date.now()));
            for (const [oldId, trade] of Object.entries(ledger)) {
                if (trade && trade.time < cutoff) delete ledger[oldId];
            }
            localStorage.setItem(key, JSON.stringify(ledger));
        } finally {
            clearTimeout(timer);
        }
    }
}
