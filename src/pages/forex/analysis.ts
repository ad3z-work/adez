export type Candle = { epoch: number; open: number; high: number; low: number; close: number };

export function candles(input: unknown): Candle[] {
    if (!Array.isArray(input)) return [];
    const result = new Map<number, Candle>();
    for (const c of input) {
        if (!c || !Number.isSafeInteger(c.epoch) || c.epoch <= 0 ||
            ![c.open, c.high, c.low, c.close].every(n => Number.isFinite(n) && n > 0) ||
            c.low > Math.min(c.open, c.close) || c.high < Math.max(c.open, c.close)) continue;
        result.set(c.epoch, c);
    }
    return [...result.values()].sort((a, b) => a.epoch - b.epoch);
}

function ema(bars: Candle[], period: number) {
    let value = bars.slice(0, period).reduce((sum, c) => sum + c.close, 0) / period;
    for (const bar of bars.slice(period)) value += (bar.close - value) * 2 / (period + 1);
    return value;
}

export function analyse(data: Candle[], seconds: number, now: number, pip: number) {
    const bars = data.filter(c => c.epoch + seconds <= now);
    if (bars.length < 50) return null;
    const recent = bars.slice(-20);
    const support = Math.min(...recent.map(c => c.low));
    const resistance = Math.max(...recent.map(c => c.high));
    const fast = ema(bars, 20);
    const slow = ema(bars, 50);
    let gain = 0, loss = 0, range = 0;
    const window = bars.slice(-15);
    for (let i = 1; i < window.length; i++) {
        const c = window[i];
        const prev = window[i - 1].close;
        gain += Math.max(0, c.close - prev);
        loss += Math.max(0, prev - c.close);
        range += Math.max(c.high, prev) - Math.min(c.low, prev);
    }
    const rsi = gain + loss ? 100 * gain / (gain + loss) : 50;
    const atr = range / 14;
    const last = bars[bars.length - 1];
    const direction = last.close > fast && fast > slow && rsi >= 55 && rsi < 75 ? 1
        : last.close < fast && fast < slow && rsi <= 45 && rsi > 25 ? -1 : 0;
    const risk = Math.ceil(1.5 * atr / pip - 1e-9) * pip;
    const entry = direction > 0 ? resistance + pip : support - pip;
    const plan = direction && risk > 0 ? {
        side: direction > 0 ? 'Long' : 'Short', entry,
        stop: entry - direction * risk, target: entry + direction * risk * 2,
    } : null;
    return { fast, slow, rsi, atr, support, resistance, plan, last };
}

export const periods = [60, 300, 900, 1800, 3600, 14400, 86400];
export const labels = ['1m', '5m', '15m', '30m', '1h', '4h', '1D'];
export type Frames = Record<number, Candle[]>;
export type Quotes = { times: number[]; prices: number[] };

// Compare the last complete minute with ten preceding complete minutes.
export function activity(history: Quotes | undefined, end: number) {
    if (!history || !Array.isArray(history.times) || !Array.isArray(history.prices)) return null;
    const { times, prices } = history;
    const start = end - 660;
    if (!times.length || times.length !== prices.length || times[0] > start) return null;
    const counts = Array<number>(11).fill(0);
    let up = 0, down = 0;
    for (let i = 0; i < times.length; i++) {
        const t = times[i];
        if (!Number.isSafeInteger(t) || (i && t < times[i - 1]) || !(Number(prices[i]) > 0)) return null;
        if (t < start || t >= end) continue;
        counts[Math.floor((t - start) / 60)]++;
        if (t >= end - 60 && i && times[i - 1] >= end - 60) {
            const change = Number(prices[i]) - Number(prices[i - 1]);
            if (change > 0) up++;
            if (change < 0) down++;
        }
    }
    if (counts.some(n => !n)) return null;
    const average = counts.slice(0, 10).reduce((a, b) => a + b, 0) / 10;
    return { count: counts[10], ratio: counts[10] / average, up, down };
}

export function review(frames: Frames, history: Quotes | undefined, pip: number, now: number, open = true) {
    const rows = periods.map((seconds, i) => {
        const data = frames[seconds] ?? [];
        const result = analyse(data, seconds, now, pip);
        const bars = data.filter(c => c.epoch + seconds <= now).slice(-20);
        const prior = bars.slice(0, 10), recent = bars.slice(10);
        const high = (items: Candle[]) => Math.max(...items.map(c => c.high));
        const low = (items: Candle[]) => Math.min(...items.map(c => c.low));
        const structure = !result ? 0 : high(recent) > high(prior) && low(recent) > low(prior) ? 1
            : high(recent) < high(prior) && low(recent) < low(prior) ? -1 : 0;
        const bias = !result ? 0 : result.last.close > result.fast && result.fast > result.slow ? 1
            : result.last.close < result.fast && result.fast < result.slow ? -1 : 0;
        const width = Math.max(pip, (result?.atr ?? 0) * 0.25);
        const tests = (support: boolean) => {
            let count = 0, inside = false;
            for (const c of bars) {
                const touches = support ? c.low <= result.support + width : c.high >= result.resistance - width;
                if (touches && !inside) count++;
                inside = touches;
            }
            return count;
        };
        const latest = data[data.length - 1];
        const current = Boolean(result && latest && latest.epoch <= now && now < latest.epoch + seconds &&
            latest.epoch === result.last.epoch + seconds);
        return { label: labels[i], result, structure, bias, current, width,
            demand: result ? tests(true) : 0, supply: result ? tests(false) : 0 };
    });
    const lastQuote = history?.times?.[history.times.length - 1];
    const flowEnd = Math.floor((open || !lastQuote ? now : lastQuote) / 60) * 60;
    const flow = lastQuote && lastQuote <= now && (!open || now - lastQuote < 90)
        ? activity(history, flowEnd) : null;
    const base = rows[1];
    const plan = base.result?.plan;
    const side = plan?.side === 'Long' ? 1 : -1;
    const aligned = rows.filter(row => row.bias === side).length;
    const filter = !open ? 'Market closed.' : rows.some(row => !row.current) ? 'Waiting for current, consecutive candles on all seven timeframes.'
        : !plan ? 'The five-minute trend and RSI do not confirm a breakout.'
        : aligned < 5 || rows.slice(4).some(row => row.bias === -side) ? 'Timeframes disagree or a higher timeframe opposes the setup.'
        : base.structure !== side ? 'The latest highs and lows do not confirm the direction.'
        : (side === 1 ? base.supply : base.demand) < 2 ? 'Waiting for a second distinct test of the breakout zone.'
        : '';
    const reason = filter || (!flow ? 'Waiting for a complete tick-volume comparison.'
        : flow.ratio < 1 || (flow.up - flow.down) * side <= 0 ? 'Quote activity or price pressure does not confirm the direction.'
        : '');
    return { rows, flow, flowEnd, reason, base, eligible: !filter };
}
