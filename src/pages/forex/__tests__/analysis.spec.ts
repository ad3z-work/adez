import { activity, analyse, candles, periods, review, type Frames } from '../analysis';

function series(direction: number, swing = 3) {
    return Array.from({ length: 80 }, (_, i) => {
        const close = 100 + direction * (i + (i % 2) * swing);
        return { epoch: (i + 1) * 60, open: close, high: close + 1, low: close - 1, close };
    });
}

test.each([1, -1])('breakout and exit prices follow trend %i', direction => {
    const bars = series(direction);
    const result = analyse(bars, 60, 81 * 60, 0.01)!;
    const plan = result.plan!;
    expect(plan.side).toBe(direction > 0 ? 'Long' : 'Short');
    expect(plan.entry).toBeCloseTo(direction > 0 ? result.resistance + 0.01 : result.support - 0.01);
    expect((plan.entry - plan.stop) * direction).toBeGreaterThan(0);
    expect(plan.target - plan.entry).toBeCloseTo(2 * (plan.entry - plan.stop));
});

test('ignores the forming candle and rejects insufficient or flat history', () => {
    const bars = series(1);
    expect(analyse(bars, 60, 4801, 0.01)).toEqual(analyse(bars.slice(0, -1), 60, 4801, 0.01));
    expect(analyse(bars.slice(0, 49), 60, 5000, 0.01)).toBeNull();
    expect(analyse(series(0), 60, 5000, 0.01)?.plan).toBeNull();
});

test('invalid and duplicate candles do not distort prices', () => {
    const [a, b] = series(1);
    expect(candles([b, a, null, b, { ...a, high: 0 }, { ...b, close: NaN }])).toEqual([a, b]);
});

test.each([1, -1])('no entry at the RSI boundary for trend %i', direction => {
    const result = analyse(series(direction, 2), 60, 81 * 60, 0.01)!;
    expect(result.rsi).toBe(direction > 0 ? 75 : 25);
    expect(result.plan).toBeNull();
});

const end = 86400 * 200;
const quotes = {
    times: Array.from({ length: 661 }, (_, i) => end - 660 + i),
    prices: Array.from({ length: 661 }, (_, i) => 100 + i / 100),
};

function sampleFrames() {
    const frames: Frames = {};
    for (const seconds of periods) {
        const bars = series(1).map((bar, i) => ({ ...bar, epoch: end - (80 - i) * seconds }));
        bars[75].high = bars[79].high;
        frames[seconds] = [...bars, { ...bars[78], epoch: end }];
    }
    return frames;
}

test('quote activity compares complete minutes and refuses gaps', () => {
    expect(activity(quotes, end)).toEqual({ count: 60, ratio: 1, up: 59, down: 0 });
    expect(activity({ times: quotes.times.slice(60), prices: quotes.prices.slice(60) }, end)).toBeNull();
});

test('a setup needs all seven frames, independent zone tests and matching quote pressure', () => {
    const frames = sampleFrames();
    const setup = review(frames, quotes, 0.01, end + 1);
    expect(setup.rows).toHaveLength(7);
    expect(setup.base.supply).toBe(2);
    expect(setup.reason).toBe('');
    expect(review(frames, quotes, 0.01, end + 1, false).reason).toMatch(/closed/);
    expect(review(frames, undefined, 0.01, end + 1).reason).toMatch(/tick-volume/);
    expect(review(frames, { ...quotes, prices: [...quotes.prices].reverse() }, 0.01, end + 1).reason).toMatch(/pressure/);
    frames[86400] = frames[86400].map(c => ({ ...c, close: 300 - c.close, open: 300 - c.open,
        high: 300 - c.low, low: 300 - c.high }));
    expect(review(frames, quotes, 0.01, end + 1).reason).toMatch(/oppose/);
    delete frames[86400];
    expect(review(frames, quotes, 0.01, end + 1).reason).toMatch(/seven/);
});

jest.mock('@/components/shared/utils/config/config', () => ({}));

test('replay uses only post-entry quotes for exits and resolves ambiguous bars stop first', async () => {
    const { simulate, resolveTrade } = await import('../backtest');
    const frames = sampleFrames();
    const plan = review(frames, quotes, 0.01, end).base.result!.plan!;
    frames[300][80].high = plan.target;
    const replay = await simulate(frames, 0.01, 1, end + 300, async () => ({
        times: [...quotes.times, end + 1, end + 2],
        prices: [...quotes.prices, plan.entry, plan.target],
    }), jest.fn());
    expect(replay.trades).toEqual([{ time: end + 1, entry: plan.entry, side: 'Long', outcome: 'Win' }]);
    expect(resolveTrade(plan, [], [{ ...frames[300][80], low: plan.stop }])).toBe('Loss');
    expect(resolveTrade(plan, [], [])).toBe('Open');
});
