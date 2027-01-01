import { type Candle, candles } from '../forex/analysis';

export type Direction = 'Rise' | 'Fall';
export type Mode = Direction | 'Alternating' | 'Candle color';
export type Settings = {
    symbol: string; fast?: boolean; side: Mode; stake: number; multiplier: number;
    target: number; loss: number; currency: string; precision: number;
};
export type Reply = {
    candles?: unknown;
    msg_type?: string;
    echo_req?: { buy?: string | number };
    subscription?: { id?: string };
    error?: { code?: string; message?: string };
    proposal?: { payout?: number | string; id: string; date_expiry: number; date_start: number; spot_time?: number; ask_price: number | string };
    buy?: { contract_id: number };
    proposal_open_contract?: {
        contract_id: number; is_sold: number | boolean; profit: number | string;
        exit_spot?: string | number; entry_spot?: string | number; payout?: string | number; entry_spot_time?: number; exit_spot_time?: number;
        date_expiry: number; entry_tick_time?: number; exit_tick_time?: number;
    };
};
export type Broker = {
    send(body: Record<string, unknown>): Promise<Reply>;
    watchSale?: (id: number, receive: (data: Reply) => void) => () => void;
};
export type Result = {
    brokerExpiry?: number; interval?: 60 | 300; level?: number; multiplier?: number; base?: number; mode?: Mode;
    entryPrice?: string; exitPrice?: string;
    side: Direction; time: number; id: number; stake: number; profit: number; entry?: number; exit?: number;
};

export function direction(c: Candle) {
    return c.close > c.open ? 'Rise' : c.close < c.open ? 'Fall' : 'Flat';
}

export function validSettings(s: Settings) {
    return !!s.symbol && (s.symbol.startsWith('frx')
        ? ['frxXAUUSD', 'frxXAGUSD'].includes(s.symbol) && s.side === 'Candle color'
        : ['Rise', 'Fall', 'Alternating'].includes(s.side)) && Number.isFinite(s.multiplier) && s.multiplier >= 1 &&
        s.stake <= s.loss && [s.stake, s.target, s.loss].every(n => n > 0 && Number.isFinite(n) &&
            Number(n.toFixed(s.precision)) === n && Number.isSafeInteger(Math.round(n * 10 ** s.precision)));
}

export function afterTrade(s: Settings, total: number, stake: number, profit: number) {
    const round = (n: number) => Number(n.toFixed(s.precision));
    const net = round(total + profit);
    const planned = profit < 0 ? round(stake * s.multiplier) : profit > 0 ? s.stake : stake;
    const remaining = round(s.loss + net);
    const next = s.symbol.startsWith('frx') && remaining > 0 && Number.isFinite(planned)
        ? Math.min(planned, remaining) : planned;
    const reason = net >= s.target ? 'Take profit reached.' : net <= -s.loss ? 'Stop loss reached.' :
        !Number.isFinite(next) || round(net - next) < -s.loss ? 'Next stake would exceed your stop loss.' : '';
    return { net, next, reason };
}

// Only explicit quote rejections prove that no contract was opened.
class RejectedQuote extends Error {
    readonly retryable: boolean;

    constructor(error: Reply['error']) {
        super(error?.message || 'Deriv rejected the opening quote.');
        this.retryable = error?.code === 'PriceMoved' || error?.code === 'ProposalExpired';
    }
}

function isQuoteRejection(error: unknown, proposal: unknown) {
    const reply = error as Reply | undefined;
    const code = reply?.error?.code;
    if (code && reply?.msg_type === 'buy' && reply.echo_req?.buy === proposal) return true;
    return code === 'PriceMoved' || code === 'InvalidContractProposal' || code === 'InvalidProposal' ||
        code === 'ProposalExpired' || code === 'ContractBuyValidationError' || code === 'MarketIsClosed';
}

export async function request(api: Broker, body: Record<string, unknown>, timeoutMs = 8000) {
    let timer: ReturnType<typeof setTimeout>;
    try {
        const reply = await Promise.race([api.send(body), new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Deriv timed out.')), timeoutMs);
        })]);
        if (body.buy && !reply.buy?.contract_id && isQuoteRejection(reply, body.buy))
            throw new RejectedQuote(reply.error);
        if (reply.error) throw new Error(reply.error.message || 'Deriv rejected the request.');
        return reply;
    } catch (error) {
        if (body.buy && isQuoteRejection(error, body.buy) && !(error as Reply).buy?.contract_id)
            throw new RejectedQuote((error as Reply).error);
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

export class MinuteSession {
    private feedVersion = 0;
    private scheduledFor?: number;
    private timer?: ReturnType<typeof setTimeout>;
    private recoveryTimer?: ReturnType<typeof setTimeout>;
    private prepared?: { start: number; deadline: number; quotes: Map<string, Promise<Reply>> };

    private discardOpening(through = Infinity) {
        clearTimeout(this.recoveryTimer);
        if (this.scheduledFor !== undefined && this.scheduledFor <= through) {
            clearTimeout(this.timer);
            this.scheduledFor = undefined;
        }
        if (this.prepared && this.prepared.start <= through) this.prepared = undefined;
    }

    invalidateFeed() {
        this.feedVersion++;
        // Invalidate in-flight work, but keep the independent broker history check
        // armed for the next opening even when the public OHLC socket drops.
        this.prepared = undefined;
    }

    private quote(side: Direction, amount: number, start: number, interval: number) {
        return request(this.api, {
            proposal: 1, amount, currency: this.settings.currency, basis: 'stake',
            contract_type: side === 'Rise' ? 'CALL' : 'PUT', underlying_symbol: this.settings.symbol,
            ...(interval === 300 ? { duration: 5, duration_unit: 'm' } : { date_expiry: start + interval }),
        });
    }

    // Before rollover the closing color is unknown. Price both directions for each
    // possible stake, but only buy the matching quote after the stake is confirmed.
    private prepareOpening(start: number, color?: Direction) {
        if (this.prepared?.start === start) return this.prepared.quotes;
        const quotes = new Map<string, Promise<Reply>>();
        if (!this.active || !this.connected()) return quotes;

        const amounts = new Set([this.stake]);
        if (this.openSide) {
            amounts.add(this.settings.stake);
            const loss = afterTrade(this.settings, this.total, this.stake, -this.stake);
            if (!loss.reason) amounts.add(loss.next);
        }
        const directions: Direction[] = color ? [color] : ['Rise', 'Fall'];
        for (const side of directions) {
            for (const amount of amounts) {
                quotes.set(side + amount, this.quote(side, amount, start, 300).catch(() => ({})));
            }
        }
        this.prepared = { start, quotes, deadline: performance.now() + 4000 };
        return quotes;
    }

    private matchesOpening(quote: Reply['proposal'], start: number, stake: number) {
        return !!quote?.id && Number(quote.date_start) === start && Number(quote.date_expiry) === start + 300 &&
            Number(quote.ask_price) === stake && Number(quote.spot_time) >= start - 2 && Number(quote.spot_time) <= start;
    }

    private refreshOpeningQuotes(quotes: Map<string, Promise<Reply>>, side: Direction, start: number,
        received: number, version: number) {
        // A local rollover timer can fire before the broker clock rolls over.
        // Refresh on the first live frame, while the previous trade is settling.
        for (const [key, candidate] of quotes) {
            if (!key.startsWith(side)) continue;
            const amount = Number(key.slice(side.length));
            quotes.set(key, candidate.then(async reply => {
                const quote = reply.proposal;
                if (this.matchesOpening(quote, start, amount)) return reply;
                if (!this.active || this.last !== start || version !== this.feedVersion ||
                    !this.connected() || performance.now() - received >= 800) return reply;
                return this.quote(side, amount, start, 300).catch(() => ({}));
            }));
        }
    }

    // A delayed OHLC frame must not force a missed opening if Deriv already has
    // both bars. The snapshot can only compete for this specific live rollover.
    private async checkOpening(start: number, retry = true) {
        const version = this.feedVersion;
        const eligible = () => this.active && this.last < start && version === this.feedVersion &&
            this.connected() && Date.now() <= (start + 2) * 1000;
        if (!eligible()) return;
        try {
            const reply = await request(this.api, {
                ticks_history: this.settings.symbol, style: 'candles', granularity: 300, count: 2, end: 'latest',
            }, 700);
            if (!eligible()) return;
            const [previous, current] = candles(reply.candles);
            if (previous?.epoch === start - 300 && current?.epoch === start) {
                void this.boundary(previous, null, current.epoch, start, current.open);
                return;
            }
        } catch {
            // The live OHLC stream remains armed if history is unavailable.
        }
        // The first history response can still end with the previous bar.
        if (retry && eligible()) this.recoveryTimer = setTimeout(() => void this.checkOpening(start, false), 400);
    }

    // Every live bar arms its successor, even when no purchase was possible on this bar.
    observeTick(tick: number) {
        if (!this.active || !this.settings.symbol.startsWith('frx') || !Number.isSafeInteger(tick)) return;
        this.scheduleOpening((Math.floor(tick / 300) + 1) * 300);
    }

    private scheduleOpening(expiry: number) {
        if (expiry === this.scheduledFor || expiry <= this.last) return;
        const delay = expiry * 1000 - Date.now();
        if (delay <= 0 || delay > 300000) return;
        clearTimeout(this.timer);
        this.scheduledFor = expiry;
        this.timer = setTimeout(() => {
            if (!this.active) return;
            // Do not depend on a successful purchase or another public tick to
            // schedule the next candle. Never replay a rollover after sleep.
            this.scheduledFor = undefined;
            this.scheduleOpening(Math.max(expiry + 300, (Math.floor(Date.now() / 300000) + 1) * 300));
            if (this.last >= expiry || Date.now() >= (expiry + 1) * 1000) return;
            this.prepareOpening(expiry);
            this.wakeSettlement?.();
            // The first tick of a new bar may already arm the following bar while
            // its predecessor is still being verified. Keep the timers independent.
            this.recoveryTimer = setTimeout(() => void this.checkOpening(expiry), 450);
        }, delay);
    }

    private level = 0;
    private openSide?: Direction;
    private nextSide?: Direction;
    private predict?: (time: number, spot: number) => void;
    private verifying = false;
    private stopReason = '';
    private finished = false;
    private wakeSettlement?: () => void;

    get plannedDirection() {
        if (this.settings.symbol.startsWith('frx')) return undefined;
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
        private estimated?: (side: Direction, stake: number, won: boolean) => void,
        private skipped?: (start: number, reason: string) => void) {
        this.stake = settings.stake;
    }

    stop(reason = 'Stopped.') {
        if (this.finished) return;
        this.active = false;
        this.discardOpening();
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

    // A null lastTick means the feed verified the close from two contiguous Deriv bars.
    async boundary(previous: Candle, lastTick: number | null, tick: number, start: number, spot?: number) {
        const interval = this.settings.symbol.startsWith('frx') ? 300 : 60;
        if (!this.active || !Number.isSafeInteger(start) || !Number.isSafeInteger(tick) ||
            start <= this.last || start % interval !== 0) return;
        const version = this.feedVersion;
        const skip = (reason: string) => {
            if (interval === 300) this.skipped?.(start, reason);
            this.message(reason);
        };
        const s = this.settings;
        const received = performance.now();
        const prepared = interval === 300 && this.prepared?.start === start ? this.prepared : undefined;
        const verifiedClose = lastTick === null && interval === 300;
        const elapsed = verifiedClose ? Math.max(tick - start, (Date.now() - start * 1000) / 1000) : tick - start;
        const deadline = Math.min(prepared?.deadline ?? Infinity, received + ((interval === 300 ? 4 : 2) - elapsed) * 1000);
        const fresh = () => performance.now() < deadline;
        const recentTick = lastTick !== null && Number.isSafeInteger(lastTick) &&
            lastTick >= start - (interval === 300 ? 10 : 2) && lastTick < start;
        if (previous.epoch !== start - interval || (!recentTick && !verifiedClose) ||
            !Number.isFinite(previous.open) || !Number.isFinite(previous.close) || previous.open <= 0 || previous.close <= 0 ||
            elapsed < 0 || elapsed > (interval === 300 ? 2 : 0) || !fresh())
            return this.message('Skipped a late or incomplete candle.');

        // Claim the opening synchronously before any quote or settlement can resolve.
        this.last = start;
        this.wakeSettlement?.();
        const color = direction(previous);
        if (interval === 300 && color === 'Flat') {
            this.discardOpening(start);
            return skip('Flat candle skipped. Waiting for the next close.');
        }
        if (this.pending && !this.verifying && this.connected() && spot !== undefined && Number.isFinite(spot) && spot > 0)
            this.predict?.(start, spot);
        const expiry = start + interval;
        const openings = interval === 300 && color !== 'Flat' && (prepared || this.pending)
            ? this.prepareOpening(start, color) : undefined;
        if (openings && color !== 'Flat' && tick === start) {
            this.refreshOpeningQuotes(openings, color, start, received, version);
        }
        this.discardOpening(start);
        // A previous expiry can settle just after the new candle starts.
        if (this.pending) {
            await new Promise<void>(resolve => {
                const timer = setTimeout(resolve, Math.max(0, deadline - performance.now()));
                this.onSettled = () => { clearTimeout(timer); resolve(); };
            });
            this.onSettled = undefined;
            if (!this.active || version !== this.feedVersion) return;
            if (this.pending || !fresh()) return skip('Settlement delayed. Skipping this opening.');
        }
        // Only one-minute alternating sessions may override the last candle with a settlement.
        const side = interval === 300 ? color : this.nextSide ?? color;
        if (side === 'Flat') return this.message('Flat candle skipped. Waiting for the next close.');
        if (interval === 60 && s.side !== 'Alternating' && side !== s.side) return this.message('Waiting for a matching close.');
        if (interval === 300 && !this.connected()) {
            // The same account may reauthorize during the opening. Never buy until
            // the live connection, correct account and other bot locks all match.
            while (this.active && version === this.feedVersion && fresh() && !this.connected()) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            if (!this.active || version !== this.feedVersion) return;
            if (!fresh() || !this.connected()) return skip('Waiting for Deriv to reconnect.');
        }
        if (interval === 60 && !this.connected()) return this.stop('Connection changed. Restart when connected.');
        this.pending = true;
        let reason = '';
        let submitted = false;
        let accepted = false;
        let unsubscribe: (() => void) | undefined;
        const paid = this.stake;
        const level = this.level;
        const risk = { interval: interval as 60 | 300, level, multiplier: s.multiplier, base: s.stake, mode: s.side };
        const nextLevel = (profit: number) => profit > 0 || s.multiplier === 1 ? 0 : profit < 0 ? level + 1 : level;
        let estimate: number | undefined;
        try {
            this.message('Checking ' + side + ' opening quote…');
            const cached = openings?.get(side + paid);
            const requested = performance.now();
            const { proposal } = await (cached ?? this.quote(side, paid, start, interval));
            if (!this.active) return;
            if (version !== this.feedVersion) return skip('Skipped interrupted quote. Waiting for a fresh opening.');
            if (!this.connected()) throw new Error('Account or connection changed.');
            if (interval === 300 && proposal?.id && !this.matchesOpening(proposal, start, paid))
                return skip('Five-minute quote missed the opening. Waiting for the next candle.');
            if (!proposal?.id || Number(proposal.date_expiry) !== expiry || Number(proposal.ask_price) !== this.stake)
                throw new Error('Deriv could not match the requested expiry or stake.');
            // Reject stale quotes even when the feed itself was delayed.
            const remaining = (start + 2 - Number(proposal.date_start)) * 1000;
            if (interval === 60 && proposal.spot_time !== undefined && Number(proposal.spot_time) !== start)
                return this.message('Opening tick missed. Waiting for the next candle.');
            if (!fresh() || (interval === 60 && !(proposal.date_start >= tick && performance.now() - requested < remaining)))
                return skip('Quote arrived late. Waiting for the next candle.');
            submitted = true;
            let buy: Reply['buy'];
            try {
                ({ buy } = await request(this.api, { buy: proposal.id, price: paid }));
            } catch (error) {
                // Only an explicit price rejection proves a second attempt cannot
                // duplicate the first. Never retry a timeout or an unknown fill.
                if (interval !== 300 || !(error instanceof RejectedQuote) || !error.retryable ||
                    !this.active || !fresh() || version !== this.feedVersion || !this.connected() ||
                    Math.abs(Date.now() - start * 1000) >= 800) throw error;
                submitted = false;
                const { proposal: retry } = await this.quote(side, paid, start, interval);
                if (!this.active || version !== this.feedVersion) return;
                if (!retry || retry.id === proposal.id || !this.matchesOpening(retry, start, paid) ||
                    !fresh() || !this.connected()) return skip('Replacement quote missed the opening.');
                submitted = true;
                ({ buy } = await request(this.api, { buy: retry.id, price: paid }));
            }
            if (!buy?.contract_id) throw new Error('Purchase not confirmed.');
            accepted = true;
            this.openSide = side;
            this.purchased?.({ ...risk, side, time: start, stake: paid, id: buy.contract_id });
            if (this.active) this.message(side + ' open · #' + buy.contract_id + ' · Waiting for settlement');
            if (interval === 60 && s.fast && s.side === 'Alternating') {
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
            let sold: Reply | undefined;
            let notifySale: ((data: Reply) => void) | undefined;
            if (interval === 300 && this.active) {
                this.scheduleOpening(expiry);
                const receiveSale = (data: Reply) => {
                    const result = data.proposal_open_contract;
                    if (!result || String(result.contract_id) !== String(buy.contract_id) || !Number(result.is_sold) ||
                        result.profit == null || result.profit === '' || !Number.isFinite(Number(result.profit)) ||
                        !Number.isSafeInteger(Number(result.date_expiry)) || Number(result.date_expiry) <= start) return;
                    sold = data;
                    notifySale?.(data);
                    this.wakeSettlement?.();
                };
                try {
                    unsubscribe = this.api.watchSale?.(buy.contract_id, receiveSale);
                } catch {
                    // A subscription failure cannot undo a purchase. Poll its ID at expiry.
                    this.message('Contract #' + buy.contract_id + ' open. Checking settlement at expiry.');
                }
            }
            for (let i = 0; i < 30 || (interval === 300 && this.active); i++) {
                // Keep checks sequential and shorten only the expiry-window retries.
                const remainingMs = (expiry - tick) * 1000 - (performance.now() - received);
                if (!sold) await this.waitForSettlementCheck(i === 0 ? remainingMs : i <= 3 ? 150 : i < 30 ? 1000 : 5000, i === 0 || interval === 300);
                let c: Reply['proposal_open_contract'];
                try {
                    // A matching final sale remains valid even if the socket closed
                    // immediately after delivery. Authentication gates new requests.
                    if (!sold && !this.connected()) throw new Error('Connection changed.');
                    const poll = () => request(this.api, { proposal_open_contract: 1, contract_id: buy.contract_id },
                        interval === 300 && i < 3 ? 800 : 8000);
                    const reply = sold ?? await (unsubscribe
                        ? Promise.race([new Promise<Reply>(resolve => { notifySale = resolve; }), poll()])
                        : poll());
                    c = reply.proposal_open_contract;
                } catch (error) {
                    if (interval !== 300 || !this.active) throw error;
                    if (sold) continue;
                    this.message('Waiting for Deriv to confirm contract #' + buy.contract_id + '. No new orders.');
                    continue;
                }
                if (interval === 300 && this.active && (!c || String(c.contract_id) !== String(buy.contract_id) ||
                    (Number(c.is_sold) && (c.profit == null || c.profit === '' || !Number.isFinite(Number(c.profit)) ||
                        !Number.isSafeInteger(Number(c.date_expiry)) || Number(c.date_expiry) <= start)))) {
                    this.message('Incomplete settlement for #' + buy.contract_id + '. Checking again before trading.');
                    continue;
                }
                if (!c || String(c.contract_id) !== String(buy.contract_id)) throw new Error('Contract unavailable.');
                if (!Number(c.is_sold)) continue;
                const profit = Number(c.profit);
                if (c.profit == null || c.profit === '' || !Number.isFinite(profit)) throw new Error('Invalid settlement.');
                const { net, next, reason: limit } = afterTrade(s, this.total, paid, profit);
                const result = { ...risk, brokerExpiry: Number(c.date_expiry), entryPrice: c.entry_spot?.toString(), exitPrice: c.exit_spot?.toString(),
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
                if (interval === 60 && s.side === 'Alternating') {
                    const opposite = side === 'Rise' ? 'Fall' : 'Rise';
                    this.nextSide = profit < 0 ? opposite : side;
                }
                this.total = net;
                this.level = nextLevel(profit);
                this.stake = next;
                this.settled(result, net, next);
                // A duration-based fill can settle seconds after the target. The confirmed
                // profit still belongs to this contract. Never replay a missed opening.
                const offset = Number(c.date_expiry) - expiry;
                reason = limit || (offset && interval === 60 ? 'Unexpected broker expiry. Check contract history.' : '');
                if (!reason && this.active && offset) {
                    this.message('Deriv expiry differed by ' + offset + 's. Waiting for the next valid opening.');
                } else if (!reason && this.active) this.message(this.nextSide
                    ? 'Next contract · ' + this.nextSide + ' at the next opening.'
                    : interval === 300 ? 'Settled. Waiting for the next candle close.' : 'Settled. Waiting for the next matching close.');
                return;
            }
            throw new Error('Settlement delayed.');
        } catch (error) {
            if (interval === 300 && this.active && (!submitted || (!accepted && error instanceof RejectedQuote))) {
                skip((error instanceof Error ? error.message : 'Quote unavailable.') + ' Retrying at the next opening.');
                return;
            }
            reason = (error instanceof Error ? error.message : 'Deriv connection failed.') +
                (submitted ? ' Check your Deriv account before restarting.' : '');
        } finally {
            try {
                unsubscribe?.();
            } catch {
                // A disconnected stream must not keep a settled contract marked pending.
            }
            if (estimate !== undefined) this.verifying = false;
            else {
                this.openSide = undefined;
                this.predict = undefined;
                this.pending = false;
                this.onSettled?.();
            }
            if (reason || !this.active) this.stop(reason || 'Stopped.');
        }
    }
}
