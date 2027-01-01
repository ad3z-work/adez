import type { MarketTick } from './ai-market-analysis';

type Outcome = 'Won' | 'Lost';
type FinalResult = Outcome | 'Ignored';
type Entry = {
    id: number;
    direction: 'Rise' | 'Fall';
    signalEpoch: number;
    entryEpoch: number;
    entryPrice?: number;
    estimate?: Outcome;
    final?: FinalResult;
};
type Stake = { level: number; nextStake: number | null };
export type StepStakeState = Stake & { waitingForOutcome: boolean; provisional: boolean };

export const validStepMultiplier = (value: number) =>
    Number.isFinite(value) &&
    value >= 1 &&
    value === Number(value.toFixed(2)) &&
    Number.isSafeInteger(Math.round(value * 100));

// Multiply currency units as integers, rounding halfway values up exactly once per loss.
function increase(stake: number, multiplier: number, precision: number) {
    const units = BigInt(stake.toFixed(precision).replace('.', ''));
    const next = (units * BigInt(Math.round(multiplier * 100)) + 50n) / 100n;
    if (next > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    const amount = Number(next) / 10 ** precision;
    return BigInt(amount.toFixed(precision).replace('.', '')) === next ? amount : null;
}

/** Keep only the unresolved suffix in purchase order. A broker result replaces, never adds to, an estimate. */
export class StepStakeLedger {
    private readonly entries = new Map<number, Entry>();
    private readonly prices = new Map<number, number>();
    private confirmed: Stake;
    private streak = 0;
    private longestWins = 0;
    private longestLosses = 0;

    records() {
        return { longestWins: this.longestWins, longestLosses: this.longestLosses };
    }

    constructor(
        private readonly base: number,
        private readonly multiplier: number,
        private readonly precision: number,
        private readonly stepSize: number
    ) {
        this.confirmed = { nextStake: base, level: 0 };
    }

    submitted(id: number, direction: Entry['direction'], signal: MarketTick) {
        this.prices.set(signal.epoch, signal.quote);
        this.entries.set(id, { id, direction, signalEpoch: signal.epoch, entryEpoch: signal.epoch + 1 });
    }

    observe(tick: MarketTick) {
        if (!this.entries.size || !Number.isSafeInteger(tick.epoch) || !Number.isFinite(tick.quote) || tick.quote <= 0)
            return;
        this.prices.set(tick.epoch, tick.quote);
        // Bound memory even if the feed skips seconds while an order remains unresolved.
        while (this.prices.size > 61) this.prices.delete(this.prices.keys().next().value);
        for (const row of this.entries.values()) {
            if (!row.final && row.entryEpoch + 1 === tick.epoch) this.estimate(row);
        }
    }

    // A contract's published entry time takes priority over the provisional next-tick assumption.
    align(id: number, entryEpoch?: number, price?: number) {
        const row = this.entries.get(id);
        if (!row || row.final) return;
        if (Number.isSafeInteger(entryEpoch) && entryEpoch > row.signalEpoch) row.entryEpoch = entryEpoch;
        if (price != null && price > 0) row.entryPrice = price;
        this.estimate(row);
    }

    private estimate(row: Entry) {
        row.estimate = undefined;
        const before = this.prices.get(row.entryEpoch - 1);
        const entry = this.prices.get(row.entryEpoch);
        const exit = this.prices.get(row.entryEpoch + 1);
        if (
            before == null ||
            entry == null ||
            exit == null ||
            (row.entryPrice != null && Math.abs(entry - row.entryPrice) > 1e-7) ||
            Math.abs(Math.abs(entry - before) - this.stepSize) > 1e-7 ||
            Math.abs(Math.abs(exit - entry) - this.stepSize) > 1e-7
        )
            return;
        const movedUp = exit > entry;
        row.estimate = movedUp === (row.direction === 'Rise') ? 'Won' : 'Lost';
    }

    estimatedResult(id: number) {
        return this.entries.get(id)?.estimate;
    }

    private apply(stake: Stake, result: FinalResult): Stake {
        if (this.multiplier === 1) return stake;
        if (result === 'Won') return { level: 0, nextStake: this.base };
        if (result === 'Ignored') return stake;
        return {
            level: stake.level + 1,
            nextStake: stake.nextStake == null ? null : increase(stake.nextStake, this.multiplier, this.precision),
        };
    }

    settle(id: number, profit: number) {
        const row = this.entries.get(id);
        if (!row || row.final) return;
        row.estimate = undefined;
        row.final = profit > 0 ? 'Won' : profit < 0 ? 'Lost' : 'Ignored';
        for (const item of this.entries.values()) {
            if (!item.final) break;
            // Only advance the records when earlier purchases have also settled.
            if (item.final === 'Won') {
                this.streak = Math.max(0, this.streak) + 1;
                this.longestWins = Math.max(this.longestWins, this.streak);
            } else if (item.final === 'Lost') {
                this.streak = Math.min(0, this.streak) - 1;
                this.longestLosses = Math.max(this.longestLosses, -this.streak);
            }
            this.confirmed = this.apply(this.confirmed, item.final);
            this.entries.delete(item.id);
        }
        if (!this.entries.size) this.prices.clear();
    }

    snapshot(): StepStakeState {
        if (this.multiplier === 1) return { ...this.confirmed, waitingForOutcome: false, provisional: false };
        let stake = this.confirmed;
        let provisional = false;
        let waitingForOutcome = false;
        for (const item of this.entries.values()) {
            const result = item.final ?? item.estimate;
            if (!result) {
                waitingForOutcome = true;
                continue;
            }
            if (result === 'Won') {
                waitingForOutcome = false;
                provisional = false;
            }
            stake = this.apply(stake, result);
            if (!item.final) provisional = true;
        }
        return { ...stake, provisional, waitingForOutcome };
    }
}
