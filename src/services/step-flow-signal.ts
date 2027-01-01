import type { MarketTick } from './ai-market-analysis';

export const STEP_FLOW_MOVES = 12;
export const STEP_FLOW_MIN_RETURN = 0.85;

export type StepDirection = 'CALL' | 'PUT';
export type StepSignal = {
    direction: StepDirection | null;
    reason: string;
    /** Counts in the newest uninterrupted window of at most 12 price changes. */
    moves: number;
    up: number;
    down: number;
    /** Length of the latest run within that window. Positive for up, negative for down. */
    streak: number;
    latest: MarketTick | null;
};

function validPrice(tick: MarketTick | undefined): tick is MarketTick {
    return (
        !!tick && Number.isSafeInteger(tick.epoch) && tick.epoch > 0 && Number.isFinite(tick.quote) && tick.quote > 0
    );
}

/** Pass Deriv's current time in seconds. A signal describes momentum, never a probability of winning. */
export function analyseStepFlow(ticks: readonly MarketTick[], nowEpoch: number, stepSize?: number): StepSignal {
    const latest = ticks[ticks.length - 1];
    const signal: StepSignal = {
        direction: null,
        reason: 'Waiting for live prices',
        moves: 0,
        up: 0,
        down: 0,
        streak: 0,
        latest: validPrice(latest) ? latest : null,
    };
    if (!signal.latest) return signal;

    // Stop at a gap, duplicate, out-of-order tick or unexpected move. Never bridge missing prices.
    let expectedStep = stepSize;
    let recentUp = 0;
    for (let i = ticks.length - 1; i > 0 && signal.moves < STEP_FLOW_MOVES; i--) {
        const previous = ticks[i - 1];
        if (!validPrice(previous) || ticks[i].epoch !== previous.epoch + 1) break;
        const change = ticks[i].quote - previous.quote;
        expectedStep ??= Math.round(Math.abs(change) * 10) / 10;
        if (![0.1, 0.2, 0.3, 0.4, 0.5].includes(expectedStep) || Math.abs(Math.abs(change) - expectedStep) > 1e-7) {
            break;
        }
        if (change > 0) {
            signal.up++;
            if (signal.moves < 4) recentUp++;
        } else {
            signal.down++;
        }
        if (signal.moves === 0 || signal.streak === signal.moves * Math.sign(change)) {
            signal.streak += Math.sign(change);
        }
        signal.moves++;
    }

    if (!Number.isFinite(nowEpoch) || nowEpoch - latest.epoch > 2 || latest.epoch - nowEpoch > 1) {
        signal.reason = 'Waiting for a fresh tick';
    } else if (signal.moves < STEP_FLOW_MOVES) {
        signal.reason = `Collecting continuous moves (${signal.moves}/${STEP_FLOW_MOVES})`;
    } else if (signal.up >= 8 && recentUp >= 3 && signal.streak >= 2) {
        signal.direction = 'CALL';
        signal.reason = `${signal.up} of 12 up, including the last two`;
    } else if (signal.down >= 8 && recentUp <= 1 && signal.streak <= -2) {
        signal.direction = 'PUT';
        signal.reason = `${signal.down} of 12 down, including the last two`;
    } else {
        signal.reason = 'Waiting for trend confirmation';
    }
    return signal;
}

/** The gross payout includes the stake. This price floor does not establish a trading edge. */
export function isStepQuoteAcceptable(ask: number, payout: number, stake: number): boolean {
    return (
        [ask, payout, stake].every(Number.isFinite) &&
        ask > 0 &&
        ask <= stake &&
        payout >= ask * (1 + STEP_FLOW_MIN_RETURN)
    );
}
