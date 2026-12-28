import type { Candle } from '../forex/analysis';

export type Direction = 'Rise' | 'Fall';
export type Mode = Direction | 'Alternating';
export type Settings = {
    symbol: string; fast?: boolean; side: Mode; stake: number; multiplier: number;
    target: number; loss: number; currency: string; precision: number;
};
type Reply = {
    error?: { message?: string };
    proposal?: { id: string; date_expiry: number; date_start: number; spot_time?: number; ask_price: number | string };
    buy?: { contract_id: number };
    proposal_open_contract?: {
        contract_id: number; is_sold: number | boolean; profit: number | string;
        exit_spot?: string | number; entry_spot?: string | number; payout?: string | number; entry_spot_time?: number; exit_spot_time?: number;
        date_expiry: number; entry_tick_time?: number; exit_tick_time?: number;
    };
};
export type Broker = { send(body: Record<string, unknown>): Promise<Reply> };
export type Result = {
    level?: number; multiplier?: number; base?: number; mode?: Mode;
    entryPrice?: string; exitPrice?: string;
    side: Direction; time: number; id: number; stake: number; profit: number; entry?: number; exit?: number;
};

export function direction(c: Candle) {
    return c.close > c.open ? 'Rise' : c.close < c.open ? 'Fall' : 'Flat';
}

export function validSettings(s: Settings) {
    return !!s.symbol && ['Rise', 'Fall', 'Alternating'].includes(s.side) && Number.isFinite(s.multiplier) && s.multiplier >= 1 &&
        s.stake <= s.loss && [s.stake, s.target, s.loss].every(n => n > 0 && Number.isFinite(n) &&
            Number(n.toFixed(s.precision)) === n && Number.isSafeInteger(Math.round(n * 10 ** s.precision)));
}

export function afterTrade(s: Settings, total: number, stake: number, profit: number) {
    const round = (n: number) => Number(n.toFixed(s.precision));
    const net = round(total + profit);
    const next = profit < 0 ? round(stake * s.multiplier) : profit > 0 ? s.stake : stake;
    const reason = net >= s.target ? 'Take profit reached.' : net <= -s.loss ? 'Stop loss reached.' :
        !Number.isFinite(next) || round(net - next) < -s.loss ? 'Next stake would exceed your stop loss.' : '';
    return { net, next, reason };
}

async function request(api: Broker, body: Record<string, unknown>) {
    let timer: ReturnType<typeof setTimeout>;
    try {
        const reply = await Promise.race([api.send(body), new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Deriv timed out.')), 8000);
        })]);
        if (reply.error) throw new Error(reply.error.message || 'Deriv rejected the request.');
        return reply;
    } finally {
        clearTimeout(timer);
    }
}

export class MinuteSession {
    private feedVersion = 0;
    invalidateFeed() { this.feedVersion++; }

    private level = 0;
    private nextSide?: Direction;
    private predict?: (time: number, spot: number) => void;
    private verifying = false;
    private stopReason = '';
    private finished = false;
    private wakeSettlement?: () => void;

    get plannedDirection() {
        return this.settings.side === 'Alternating' ? this.nextSide : this.settings.side;
    }

    private waitForSettlementCheck(delay: number, interruptible: boolean) {
        return new Promise<void>(resolve => {
            const wake = () => {
                clearTimeout(timer);
                if (this.wakeSettlement === wake) this.wakeSettlement = undefined;
                resolve();
            };
            const timer = setTimeout(wake, Math.max(0, delay));
            if (interruptible) this.wakeSettlement = wake;
        });
    }
    private active = true;
    private pending = false;
    private onSettled?: () => void;
    private total = 0;
    private stake: number;

    constructor(private settings: Settings, private api: Broker, private connected: () => boolean,
        private message: (text: string) => void, private settled: (result: Result, net: number, next: number) => void,
        private done: (reason: string) => void, private last: number,
        private purchased?: (trade: Omit<Result, 'profit'>) => void,
        private estimated?: (side: Direction, stake: number, won: boolean) => void) {
        this.stake = settings.stake;
    }

    stop(reason = 'Stopped.') {
        if (this.finished) return;
        this.active = false;
        if (!this.stopReason || reason !== 'Stopped.') this.stopReason = reason;
        if (this.pending || this.verifying) this.message(this.stopReason + ' Checking outstanding orders.');
        else {
            this.finished = true;
            this.done(this.stopReason);
        }
    }

    private async readEntry(id: number, expiry: number) {
        for (const delay of [3500, 6000, 12000]) {
            await new Promise(resolve => setTimeout(resolve, delay));
            if (!this.active || !this.connected() || this.last >= expiry) return;
            try {
                const { proposal_open_contract: c } = await request(this.api, {
                    proposal_open_contract: 1, contract_id: id,
                });
                if (!c || String(c.contract_id) !== String(id) || Number(c.date_expiry) !== expiry || Number(c.is_sold)) return;
                const entry = Number(c.entry_spot);
                const payout = Number(c.payout);
                if (Number.isFinite(entry) && entry > 0 && Number.isFinite(payout) && payout > 0) return { entry, payout };
            } catch {
                // Without a verified entry, fall back to the normal settlement path.
            }
        }
    }

    async boundary(previous: Candle, lastTick: number, tick: number, start: number, spot?: number) {
        if (!this.active || start <= this.last || start % 60 !== 0) return;
        this.last = start;
        // The live opening can arrive ahead of the previous tick's local expiry timer.
        this.wakeSettlement?.();
        const version = this.feedVersion;
        const s = this.settings;
        // Deriv's first OHLC update can arrive before the local clock rolls over.
        // Bound elapsed processing time independently of device clock changes.
        const received = performance.now();
        const deadline = received + (start + 2 - tick) * 1000;
        const fresh = () => performance.now() < deadline;
        if (previous.epoch !== start - 60 || lastTick < start - 2 || lastTick >= start ||
            tick !== start || !fresh())
            return this.message('Skipped a late or incomplete candle.');
        if (this.pending && !this.verifying && this.connected() && spot !== undefined && Number.isFinite(spot) && spot > 0)
            this.predict?.(start, spot);
        // A previous expiry can settle just after the new candle starts.
        if (this.pending) {
            await new Promise<void>(resolve => {
                const timer = setTimeout(resolve, Math.max(0, deadline - performance.now()));
                this.onSettled = () => { clearTimeout(timer); resolve(); };
            });
            this.onSettled = undefined;
            if (!this.active || version !== this.feedVersion) return;
            if (this.pending || !fresh()) return this.message('Settlement delayed. Skipping this opening.');
        }
        // Resolve direction after the wait so a just-settled loss changes this order.
        const side = this.nextSide ?? direction(previous);
        if (side === 'Flat') return this.message('Flat candle skipped. Waiting for the next close.');
        if (s.side !== 'Alternating' && side !== s.side) return this.message('Waiting for a matching close.');
        if (!this.connected()) return this.stop('Connection changed. Restart when connected.');
        this.pending = true;
        let reason = '';
        let submitted = false;
        const expiry = start + 60;
        const paid = this.stake;
        const level = this.level;
        const risk = { level, multiplier: s.multiplier, base: s.stake, mode: s.side };
        const nextLevel = (profit: number) => profit > 0 || s.multiplier === 1 ? 0 : profit < 0 ? level + 1 : level;
        let estimate: number | undefined;
        try {
            this.message('Checking ' + side + ' opening quote…');
            const requested = performance.now();
            const { proposal } = await request(this.api, {
                proposal: 1, amount: this.stake, currency: s.currency, basis: 'stake',
                contract_type: side === 'Rise' ? 'CALL' : 'PUT', underlying_symbol: s.symbol, date_expiry: expiry,
            });
            if (!this.active) return;
            if (version !== this.feedVersion) return this.message('Skipped interrupted quote. Waiting for a fresh opening.');
            if (!this.connected()) throw new Error('Account or connection changed.');
            if (!proposal?.id || Number(proposal.date_expiry) !== expiry || Number(proposal.ask_price) !== this.stake)
                throw new Error('Deriv could not match the requested expiry or stake.');
            // Reject stale quotes even when the feed itself was delayed.
            const remaining = (start + 2 - Number(proposal.date_start)) * 1000;
            if (proposal.spot_time !== undefined && Number(proposal.spot_time) !== start)
                return this.message('Opening tick missed. Waiting for the next candle.');
            if (!fresh() || !(proposal.date_start >= tick && performance.now() - requested < remaining))
                return this.message('Quote arrived late. Waiting for the next candle.');
            submitted = true;
            const { buy } = await request(this.api, { buy: proposal.id, price: this.stake });
            if (!buy?.contract_id) throw new Error('Purchase not confirmed.');
            this.purchased?.({ ...risk, side, time: start, stake: paid, id: buy.contract_id });
            if (this.active) this.message(side + ' open · #' + buy.contract_id + ' · Waiting for settlement');
            if (s.fast && s.side === 'Alternating') {
                void this.readEntry(buy.contract_id, expiry).then(data => {
                    if (!data || !this.active || this.last !== start || !this.pending || data.payout <= paid) return;
                    this.predict = (time, exit) => {
                        if (time !== expiry || exit === data.entry) return;
                        const won = side === 'Rise' ? exit > data.entry : exit < data.entry;
                        const profit = won ? Number((data.payout - paid).toFixed(s.precision)) : -paid;
                        const next = afterTrade(s, this.total, paid, profit);
                        // Reserve the full unsettled stake even on a provisional win.
                        if (next.reason || Number((this.total - paid - next.next).toFixed(s.precision)) < -s.loss) return;
                        estimate = profit;
                        this.predict = undefined;
                        this.verifying = true;
                        this.pending = false;
                        this.nextSide = won ? side : side === 'Rise' ? 'Fall' : 'Rise';
                        this.level = nextLevel(profit);
                        this.stake = next.next;
                        this.estimated?.(this.nextSide, next.next, won);
                    };
                });
            }
            for (let i = 0; i < 30; i++) {
                // Keep checks sequential and shorten only the expiry-window retries.
                const remainingMs = (expiry - tick) * 1000 - (performance.now() - received);
                await this.waitForSettlementCheck(i === 0 ? remainingMs : i <= 3 ? 150 : 1000, i === 0);
                if (!this.connected()) throw new Error('Connection changed.');
                const { proposal_open_contract: c } = await request(this.api, {
                    proposal_open_contract: 1, contract_id: buy.contract_id,
                });
                if (!c || String(c.contract_id) !== String(buy.contract_id)) throw new Error('Contract unavailable.');
                if (!Number(c.is_sold)) continue;
                const profit = Number(c.profit);
                if (c.profit == null || c.profit === '' || !Number.isFinite(profit)) throw new Error('Invalid settlement.');
                const { net, next, reason: limit } = afterTrade(s, this.total, paid, profit);
                const result = { ...risk, entryPrice: c.entry_spot?.toString(), exitPrice: c.exit_spot?.toString(),
                    side, time: start, stake: paid, profit, id: buy.contract_id,
                    entry: c.entry_spot_time ?? c.entry_tick_time, exit: c.exit_spot_time ?? c.exit_tick_time };
                if (estimate !== undefined) {
                    this.total = net;
                    this.settled(result, net, this.stake);
                    if (profit !== estimate || Number(c.date_expiry) !== expiry)
                        reason = 'Deriv settlement differed from the estimate. Trading stopped.';
                    else reason = limit;
                    return;
                }
                if (s.side === 'Alternating') {
                    const opposite = side === 'Rise' ? 'Fall' : 'Rise';
                    this.nextSide = profit < 0 ? opposite : side;
                }
                this.total = net;
                this.level = nextLevel(profit);
                this.stake = next;
                this.settled(result, net, next);
                reason = Number(c.date_expiry) !== expiry ? 'Unexpected broker expiry. Check contract history.' : limit;
                if (!reason && this.active) this.message(this.nextSide
                    ? 'Next contract · ' + this.nextSide + ' at the next opening.'
                    : 'Settled. Waiting for the next matching close.');
                return;
            }
            throw new Error('Settlement delayed.');
        } catch (error) {
            reason = (error instanceof Error ? error.message : 'Deriv connection failed.') +
                (submitted ? ' Check your Deriv account before restarting.' : '');
        } finally {
            if (estimate !== undefined) this.verifying = false;
            else {
                this.predict = undefined;
                this.pending = false;
                this.onSettled?.();
            }
            if (reason || !this.active) this.stop(reason || 'Stopped.');
        }
    }
}
