export type Signal = {
    code: string; side: string; entry: number; target: number; stop: number;
    candle: number; expires: number;
};
export type Limits = { stake: number; stop: number; target: number; count: number; currency: string };
type Reply = {
    error?: { message?: string };
    contracts_for?: { available: { contract_type: string; multiplier_range?: number[] }[] };
    proposal?: { id: string; ask_price: number | string };
    buy?: { contract_id: number | string };
};
export type TradingApi = { send: (request: Record<string, unknown>) => Promise<Reply> };

export function validate(limits: Limits, precision: number) {
    const { stake, stop, target, count } = limits;
    return [stake, stop, target].every(n => Number.isFinite(n) && n > 0 && Number(n.toFixed(precision)) === n) &&
        stop < stake && Number.isSafeInteger(count) && count > 0 && count <= 100 &&
        Number.isSafeInteger(Math.round(stake * count * 10 ** precision));
}

export function crossed(s: Signal, price: number) {
    return s.side === 'Long' ? price >= s.entry && price < s.target : price <= s.entry && price > s.target;
}

async function request(api: TradingApi, body: Record<string, unknown>) {
    let timer: ReturnType<typeof setTimeout>;
    try {
        const reply = await Promise.race([api.send(body), new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Deriv response timed out.')), 10000);
        })]);
        return reply;
    } finally {
        clearTimeout(timer);
    }
}

export class Execution {
    private attempts = new Set<string>();
    private reserved = 0;
    private confirmed = 0;
    private active = true;

    constructor(private limits: Limits, private api: TradingApi, private valid: (s: Signal) => boolean,
        private report: (s: Signal, message: string) => void, private halt: (reason: string) => void,
        private claim: (s: Signal) => boolean,
        private record?: (id: number | string) => void) {}

    stop() { this.active = false; }

    async trigger(signal: Signal, price: number) {
        const key = signal.code + '/' + signal.candle;
        const current = () => this.active && Date.now() < signal.expires && this.valid(signal);
        if (!current() || !crossed(signal, price) || this.attempts.has(key)) return;
        this.attempts.add(key);
        if (this.reserved >= this.limits.count) return this.report(signal, 'Session cap reached.');
        this.reserved++;
        const { stake, currency, target, stop } = this.limits;
        const symbol = 'frx' + signal.code;
        const type = signal.side === 'Long' ? 'MULTUP' : 'MULTDOWN';
        let submitted = false;
        this.report(signal, 'Checking contract…');
        try {
            const contracts = await request(this.api, { contracts_for: symbol });
            if (!current()) throw new Error('Signal expired or stopped.');
            const contract = contracts.contracts_for?.available.find(c => c.contract_type === type);
            if (!contract?.multiplier_range?.includes(100)) throw new Error('100× multiplier unavailable.');
            const quote = await request(this.api, {
                proposal: 1, basis: 'stake', amount: stake, currency, underlying_symbol: symbol,
                contract_type: type, multiplier: 100, limit_order: { stop_loss: stop, take_profit: target },
            });
            const ask = Number(quote.proposal?.ask_price);
            if (!quote.proposal?.id || !(ask > 0 && ask <= stake))
                throw new Error(quote.error?.message || 'Invalid quote or price above stake.');
            if (!current()) throw new Error('Stopped, stale or price reversed.');
            if (!this.claim(signal)) throw new Error('Already submitted for this candle.');
            submitted = true;
            const reply = await request(this.api, { buy: quote.proposal.id, price: ask });
            if (reply.error) {
                submitted = false;
                throw new Error(reply.error.message || 'Purchase rejected.');
            }
            if (!reply.buy?.contract_id) throw new Error();
            this.record?.(reply.buy.contract_id);
            this.report(signal, 'Bought · #' + reply.buy.contract_id + ' · ' + ask + ' ' + currency);
            this.confirmed++;
            if (this.confirmed >= this.limits.count && this.active) this.halt('Session order cap reached.');
        } catch (error) {
            if (submitted) {
                this.report(signal, 'Purchase unconfirmed. Check Deriv before restarting.');
                this.halt('Unconfirmed purchase. Check your Deriv account.');
            } else {
                this.reserved--;
                this.report(signal, error instanceof Error ? error.message : 'Deriv request rejected.');
            }
        }
    }
}
