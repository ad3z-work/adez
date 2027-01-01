import { isProduction, WS_SERVERS } from '@/components/shared/utils/config/config';
import { type Candle,candles } from '../forex/analysis';

function subscribe(symbol: string, draw: (bars: Candle[], precision: number, tick: number) => void,
    boundary: (previous: Candle, last: number | null, tick: number, start: number, spot: number) => void, fail: (text: string) => void, interval: 60 | 300 = 60, count = 3) {
    const socket = new WebSocket((isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING).replace('https:', 'wss:'));
    let bars: Candle[] = [];
    let last = 0;
    let closed = false;
    const keepAlive = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ ping: 1 }));
    }, 30000);
    const timer = setInterval(() => {
        if (Date.now() - received > (interval === 300 ? 45000 : 10000)) disconnect('Candle stream delayed.');
    }, 1000);
    let received = Date.now();
    function close() {
        closed = true;
        clearInterval(timer);
        clearInterval(keepAlive);
        socket.close();
    }
    function disconnect(text: string) {
        if (closed) return;
        close();
        fail(text);
    }
    socket.onerror = socket.onclose = () => disconnect('Market feed interrupted.');
    socket.onopen = () => socket.send(JSON.stringify({
        ticks_history: symbol, count, style: 'candles', granularity: interval, end: 'latest', subscribe: 1,
    }));
    socket.onmessage = ({ data }) => {
        if (closed) return;
        try {
            const reply = JSON.parse(data);
            if (reply.error) return disconnect(reply.error.message);
            if (reply.candles) {
                bars = candles(reply.candles);
                last = 0;
                return;
            }
            const c = reply.ohlc;
            if (!c || c.symbol !== symbol || c.granularity !== interval || !Number.isSafeInteger(c.epoch) || c.epoch < last || (interval === 60 && c.epoch === last)) return;
            const start = c.open_time;
            const current = candles([{ epoch: start, open: +c.open, high: +c.high, low: +c.low, close: +c.close }])[0];
            if (!current || start !== Math.floor(c.epoch / interval) * interval || !Number.isInteger(c.pip_size) ||
                c.pip_size < 0 || c.pip_size > 12) return disconnect('Invalid candle received.');
            if (Math.abs(Date.now() - c.epoch * 1000) > 5000) return disconnect('Delayed quotes. Check your device clock and connection.');
            received = Date.now();
            const previous = bars[bars.length - 1];
            if (previous && previous.epoch > start) return;
            if (previous && previous.epoch < start && last) {
                boundary(previous, last, c.epoch, start, current.open);
            } else if (interval === 300 && !last && previous?.epoch === start && c.epoch <= start + 2) {
                // On reconnect the history may already include the opening bar.
                const closedBar = bars[bars.length - 2];
                if (closedBar?.epoch === start - interval) boundary(closedBar, null, c.epoch, start, current.open);
            }
            bars = [...bars.filter(b => b.epoch < start).slice(1 - count), current];
            last = c.epoch;
            draw(bars, c.pip_size, last);
        } catch {
            disconnect('Unable to read the candle stream.');
        }
    };
    return close;
}

export function watch(...[symbol, draw, boundary, fail, interval, count]: Parameters<typeof subscribe>) {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    let cancel: (() => void) | undefined;
    let delay = 1000;
    function reconnect(reason: string) {
        if (stopped) return;
        fail(reason + ' Retrying in ' + delay / 1000 + (interval === 300 ? 's.' : 's. Entries paused.'));
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 15000);
    }
    function connect() {
        if (stopped) return;
        try {
            // Each connection starts with empty tick state. Never replay a missed opening.
            cancel = subscribe(symbol, (...args) => {
                delay = 1000;
                draw(...args);
            }, boundary, reconnect, interval, count);
        } catch {
            reconnect('Could not connect to Deriv.');
        }
    }
    connect();
    return () => {
        stopped = true;
        clearTimeout(retry);
        cancel?.();
    };
}
