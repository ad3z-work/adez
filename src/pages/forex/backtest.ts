import { isProduction, WS_SERVERS } from '@/components/shared/utils/config/config';
import { candles, periods, review, type Candle, type Frames, type Quotes } from './analysis';

type Plan = { side: string; entry: number; stop: number; target: number };
export type Trade = { time: number; entry: number; side: string; outcome: 'Win' | 'Loss' | 'Open' };
type Response = { candles?: Candle[]; history?: Quotes; error?: { message: string } };

export function resolveTrade(plan: Plan, prices: number[], future: Candle[]): Trade['outcome'] {
    const long = plan.side === 'Long';
    for (const price of prices) {
        if (long ? price <= plan.stop : price >= plan.stop) return 'Loss';
        if (long ? price >= plan.target : price <= plan.target) return 'Win';
    }
    for (const c of future) {
        // Intrabar order is unknown. Resolve ambiguous later candles against the trade.
        if (long ? c.low <= plan.stop : c.high >= plan.stop) return 'Loss';
        if (long ? c.high >= plan.target : c.low <= plan.target) return 'Win';
    }
    return 'Open';
}

export async function simulate(frames: Frames, pip: number, count: number, now: number,
    ticks: (start: number, end: number) => Promise<Quotes>, progress: (value: number) => void) {
    const sample = frames[300].filter(c => c.epoch + 300 <= now).slice(-count);
    if (!sample.length) throw new Error('No completed candles available.');
    const trades: Trade[] = [];
    let skipped = 0;
    for (const [index, candle] of sample.entries()) {
        progress(index + 1);
        const time = candle.epoch;
        const view: Frames = {};
        for (const n of periods) view[n] = frames[n].filter(c => c.epoch <= time).slice(-150);
        const check = review(view, undefined, pip, time);
        const plan = check.base.result?.plan;
        if (check.rows.some(r => !r.current)) { skipped++; continue; }
        if (!plan || !check.eligible) continue;
        const long = plan.side === 'Long';
        if (long ? candle.high < plan.entry : candle.low > plan.entry) continue;
        const quotes = await ticks(time - 720, time + 299);
        const prices = quotes.prices.map(Number);
        const cross = prices.findIndex((price, i) => quotes.times[i] >= time && (long ? price >= plan.entry : price <= plan.entry));
        if (cross < 0 || !prices.every(p => Number.isFinite(p) && p > 0)) { skipped++; continue; }
        const at = quotes.times[cross];
        if (at >= time + 300 || (long ? prices[cross] >= plan.target : prices[cross] <= plan.target)) continue;
        // Only quotes and completed candles known before the breakout may qualify it.
        const minute = Math.floor(at / 60) * 60;
        view[60] = frames[60].filter(c => c.epoch <= minute).slice(-150);
        const cutoff = quotes.times.findIndex(t => t >= minute);
        const prior = { times: quotes.times.slice(0, cutoff), prices: prices.slice(0, cutoff) };
        const signal = review(view, prior, pip, minute);
        if (!signal.flow || signal.rows.some(r => !r.current)) { skipped++; continue; }
        if (signal.reason) continue;
        const outcome = resolveTrade(plan, prices.slice(cross + 1), sample.slice(index + 1));
        trades.push({ time: at, entry: plan.entry, side: plan.side, outcome });
    }
    return { trades, skipped, tested: sample.length, start: sample[0].epoch, end: sample[sample.length - 1].epoch + 300 };
}

export async function backtest(code: string, pip: number, count: number, signal: AbortSignal, progress: (n: number) => void) {
    const socket = new WebSocket((isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING).replace('https:', 'wss:'));
    const now = Math.floor(Date.now() / 1000);
    let id = 0;
    function request(body: object): Promise<Response> {
        return new Promise((resolve, reject) => {
            const fail = () => finish(undefined, 'Historical request interrupted. Try again.');
            const timer = setTimeout(fail, 20000);
            function finish(data?: Response, message?: string) {
                clearTimeout(timer);
                signal.removeEventListener('abort', fail);
                socket.onopen = socket.onclose = socket.onmessage = null;
                if (message || !data) reject(new Error(message || 'No history.'));
                else resolve(data);
            }
            if (signal.aborted || socket.readyState > WebSocket.OPEN) return fail();
            signal.addEventListener('abort', fail, { once: true });
            const requestId = ++id;
            const send = () => socket.send(JSON.stringify({ ticks_history: 'frx' + code, req_id: requestId, ...body }));
            socket.onclose = fail;
            socket.onmessage = event => {
                try {
                    const data = JSON.parse(event.data);
                    if (data.req_id === requestId) finish(data, data.error?.message);
                } catch { fail(); }
            };
            if (socket.readyState === WebSocket.OPEN) send();
            else socket.onopen = send;
        });
    }
    try {
        const frames: Frames = {};
        for (const seconds of periods) {
            const reply = await request({ style: 'candles', granularity: seconds, end: 'latest',
                count: Math.ceil(count * 300 / seconds) + 250, adjust_start_time: 1 });
            frames[seconds] = candles(reply.candles);
            if (!frames[seconds].length) throw new Error('Missing timeframe history.');
        }
        return await simulate(frames, pip, count, now, async (start, end) => {
            const data = await request({ style: 'ticks', start, end, count: 5000 });
            if (!data.history || data.history.times.length !== data.history.prices.length) throw new Error('Incomplete quote history.');
            return data.history;
        }, progress);
    } finally {
        socket.close();
    }
}
