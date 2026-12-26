import { isProduction, WS_SERVERS } from '@/components/shared/utils/config/config';
import { appendScannerDigit, scannerTickGap } from './consecutive-scanner';
import { readLastDigit } from './digit-entry-rules';
import {
    FEED_CONNECT_TIMEOUT,
    FIRST_QUOTE_TIMEOUT,
    MarketTickStreams,
    STALE_QUOTE_TIMEOUT,
} from './market-tick-streams';

export type ScannerMarket = {
    symbol: string;
    digits: readonly number[];
    updated?: number;
    unavailable?: boolean;
};

type MarketStream = {
    market: ScannerMarket;
    epoch?: number;
    precision?: number;
};

type PreviewMessage = {
    msg_type?: string;
    req_id?: number;
    echo_req?: { ticks_history?: string; ticks?: string; req_id?: number };
    subscription?: { id: string };
    error?: unknown;
    pip_size?: number;
    history?: { prices?: (string | number)[]; times?: number[] };
    tick?: { symbol?: string; quote?: string | number; epoch?: number; pip_size?: number };
};

function invalidate(stream: MarketStream) {
    stream.market = { symbol: stream.market.symbol, digits: [], unavailable: true };
}

function appendTick(stream: MarketStream, epoch: number, price: number | string, precision?: number) {
    if (!Number.isSafeInteger(epoch) || epoch <= 0) return invalidate(stream);
    if (stream.epoch !== undefined && epoch <= stream.epoch) return;
    const digit = typeof price === 'number' || typeof price === 'string' ? readLastDigit(price, precision) : undefined;
    const { symbol, digits } = stream.market;
    const continuous = !scannerTickGap(symbol, stream.epoch, epoch) && precision === stream.precision;
    stream.epoch = epoch;
    if (digit === undefined) return invalidate(stream);
    stream.precision = precision;
    stream.market = {
        symbol,
        digits: appendScannerDigit(continuous ? digits : [], digit),
        updated: Date.now(),
    };
}

function receive(stream: MarketStream, message: PreviewMessage) {
    if (message.error) return invalidate(stream);
    if (message.msg_type === 'history') {
        const { prices, times } = message.history ?? {};
        if (!Array.isArray(prices) || !Array.isArray(times) || !prices.length || prices.length !== times.length) {
            return invalidate(stream);
        }
        prices.forEach((price, index) => appendTick(stream, times[index], price, message.pip_size));
    } else if (message.msg_type === 'tick') {
        const { quote, epoch, pip_size } = message.tick ?? {};
        appendTick(stream, epoch, quote, pip_size ?? stream.precision);
    }
}

/** Public data only. The trading session always starts with its own fresh feed. */
export function watchConsecutivePreview(
    symbols: readonly string[],
    publish: (markets: readonly ScannerMarket[]) => void
): () => void {
    const selected = Array.from(new Set(symbols));
    if (!selected.length) {
        publish([]);
        return () => undefined;
    }

    const streams = new Map<string, MarketStream>();
    let socket: WebSocket | undefined;
    let retryDelay = 1000;
    let retry: ReturnType<typeof setTimeout>;
    let heartbeat: ReturnType<typeof setInterval>;
    let frame: ReturnType<typeof setTimeout> | undefined;

    // A burst of history replies or simultaneous ticks needs only one UI update.
    function schedule() {
        if (frame !== undefined) return;
        frame = setTimeout(() => {
            frame = undefined;
            publish(Array.from(streams.values(), stream => stream.market));
        }, 100);
    }

    function disconnect() {
        clearInterval(heartbeat);
        const current = socket;
        socket = undefined;
        current?.close();
    }

    function reconnect() {
        disconnect();
        streams.forEach(invalidate);
        schedule();
        retry = setTimeout(connect, retryDelay);
        retryDelay = Math.min(30_000, retryDelay * 2);
    }

    function connect() {
        const connectingAt = Date.now();
        let openedAt: number | undefined;
        let lastQuoteAt: number | undefined;
        selected.forEach(symbol => streams.set(symbol, { market: { symbol, digits: [] } }));
        try {
            const endpoint = new URL(isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING);
            if (endpoint.protocol === 'https:') endpoint.protocol = 'wss:';
            const source = new WebSocket(endpoint);
            const subscriptions = new MarketTickStreams(source);
            socket = source;
            source.onopen = () => {
                if (source !== socket) return;
                openedAt = Date.now();
                try {
                    selected.forEach(symbol => subscriptions.subscribe(symbol, true));
                } catch {
                    reconnect();
                }
            };
            source.onclose = source.onerror = () => {
                if (source === socket) reconnect();
            };
            source.onmessage = ({ data }) => {
                if (source !== socket) return;
                let message: PreviewMessage;
                try {
                    message = JSON.parse(data);
                } catch {
                    return;
                }
                if (!message) return;
                const symbol = subscriptions.resolve(message);
                if (!symbol) return;
                const stream = streams.get(symbol);
                if (!stream) return;
                const previous = stream.market;
                receive(stream, message);
                if (previous === stream.market) return;
                if (stream.market.unavailable) {
                    subscriptions.failed(symbol);
                } else {
                    subscriptions.received(symbol);
                    lastQuoteAt = stream.market.updated;
                    if (message.msg_type === 'tick') retryDelay = 1000;
                }
                schedule();
            };
            heartbeat = setInterval(() => {
                const now = Date.now();
                if (openedAt === undefined) {
                    if (now - connectingAt >= FEED_CONNECT_TIMEOUT) reconnect();
                    return;
                }
                if (
                    lastQuoteAt === undefined
                        ? now - openedAt >= FIRST_QUOTE_TIMEOUT + STALE_QUOTE_TIMEOUT
                        : now - lastQuoteAt >= 12_000
                ) {
                    return reconnect();
                }
                try {
                    subscriptions.recover(now, symbol => {
                        const stream = streams.get(symbol);
                        if (!stream || stream.market.unavailable) return;
                        invalidate(stream);
                        schedule();
                    });
                } catch {
                    reconnect();
                }
            }, 1000);
        } catch {
            reconnect();
        }
    }

    connect();
    return () => {
        clearTimeout(retry);
        clearTimeout(frame);
        disconnect();
    };
}
