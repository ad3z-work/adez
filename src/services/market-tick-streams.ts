import { MAX_PARITY_STREAK } from './digit-entry-rules';

// WebSocket setup and initial history can take much longer than an ordinary tick.
export const FEED_CONNECT_TIMEOUT = 30_000;
export const FIRST_QUOTE_TIMEOUT = 15_000;
export const STALE_QUOTE_TIMEOUT = 8_000;
const RETIRED_LIMIT = 128;

type Subscription = {
    request: number;
    id?: string;
    cancelling?: string;
    retryForget?: boolean;
    forgetAttempts?: number;
    deadline: number;
    retries: number;
};

type StreamMessage = {
    req_id?: number;
    error?: unknown;
    forget?: number;
    msg_type?: string;
    echo_req?: { req_id?: number; ticks?: string; ticks_history?: string };
    subscription?: { id: string };
    tick?: { symbol?: string };
};

/** Tracks subscriptions on one public socket. A failed market must not reset its neighbours. */
export class MarketTickStreams {
    private requests = new Map<number, string>();
    private subscriptions = new Map<string, string>();
    private streams = new Map<string, Subscription>();
    private orphanRequests = new Map<number, string>();
    private retiredIds = new Set<string>();
    private sequence = 0;

    constructor(private readonly socket: WebSocket) {}

    get size() {
        return this.streams.size;
    }

    subscribe(symbol: string, withHistory = false) {
        if (this.streams.has(symbol)) return;
        const request = ++this.sequence;
        this.requests.set(request, symbol);
        this.streams.set(symbol, { request, retries: 0, deadline: Date.now() + FIRST_QUOTE_TIMEOUT });
        const params = withHistory
            ? { ticks_history: symbol, count: MAX_PARITY_STREAK, end: 'latest', style: 'ticks' }
            : { ticks: symbol };
        this.socket.send(JSON.stringify({ ...params, subscribe: 1, req_id: request }));
    }

    resolve(message: StreamMessage) {
        const id = message.subscription?.id;
        const request = message.req_id ?? message.echo_req?.req_id;
        if (id && this.retiredIds.has(id)) return;
        const orphan = this.orphanRequests.get(request);
        if (orphan) {
            if (id && !this.subscriptions.has(id)) {
                this.orphanRequests.delete(request);
                const current = this.streams.get(orphan);
                // A timed-out request may have succeeded. Release its id before trying again.
                if (!current.id && !current.cancelling) {
                    this.rememberOrphan(current.request, orphan);
                    this.cancel(orphan, current, id, Date.now());
                } else {
                    this.retire(id);
                    this.socket.send(JSON.stringify({ forget: id }));
                }
            }
            return;
        }
        const symbol =
            message.tick?.symbol ??
            message.echo_req?.ticks ??
            message.echo_req?.ticks_history ??
            this.requests.get(request) ??
            this.subscriptions.get(id);
        if (!symbol) return;
        const stream = this.streams.get(symbol);
        if (!stream || (request != null && stream.request !== request)) return;
        if (stream.cancelling) {
            // Deriv can reject an immediate replacement with AlreadySubscribed.
            // Wait for the matching forget reply, or let the watchdog handle a lost reply.
            if (request === stream.request) {
                if (message.error) stream.retryForget = stream.forgetAttempts < 2;
                else if (message.forget === 1 || message.forget === 0) this.resume(symbol, stream, Date.now());
            }
            return;
        }
        if (id) {
            if (stream.id && stream.id !== id) return;
            // After a retry, only its correlated response can establish a new id.
            if (!stream.id && stream.retries && request == null) return;
            stream.id = id;
            this.subscriptions.set(id, symbol);
        }
        return symbol;
    }

    received(symbol: string) {
        const stream = this.streams.get(symbol);
        if (!stream) return;
        stream.deadline = Date.now() + STALE_QUOTE_TIMEOUT;
        stream.retries = 0;
    }

    failed(symbol: string) {
        const stream = this.streams.get(symbol);
        if (!stream) return;
        const backoff = Math.min(30_000, 1000 * 2 ** stream.retries);
        stream.deadline = Math.min(stream.deadline, Date.now() + backoff);
    }

    recover(now: number, invalidate: (symbol: string) => void) {
        for (const [symbol, stream] of this.streams) {
            if (now < stream.deadline) continue;
            invalidate(symbol);
            if (stream.id || stream.retryForget) {
                this.cancel(symbol, stream, stream.id ?? stream.cancelling, now);
            } else {
                if (!stream.cancelling) this.rememberOrphan(stream.request, symbol);
                this.resume(symbol, stream, now);
            }
        }
    }

    private rememberOrphan(request: number, symbol: string) {
        this.orphanRequests.set(request, symbol);
        if (this.orphanRequests.size > RETIRED_LIMIT) {
            this.orphanRequests.delete(this.orphanRequests.keys().next().value);
        }
    }

    private retire(id: string) {
        this.subscriptions.delete(id);
        this.retiredIds.add(id);
        if (this.retiredIds.size > RETIRED_LIMIT) this.retiredIds.delete(this.retiredIds.values().next().value);
    }

    private cancel(symbol: string, stream: Subscription, id: string, now: number) {
        this.retire(id);
        this.requests.delete(stream.request);
        stream.request = ++this.sequence;
        this.requests.set(stream.request, symbol);
        stream.forgetAttempts = stream.cancelling === id ? stream.forgetAttempts + 1 : 1;
        stream.cancelling = id;
        stream.retryForget = false;
        stream.id = undefined;
        stream.deadline = now + 3000;
        this.socket.send(JSON.stringify({ forget: id, req_id: stream.request }));
    }

    private resume(symbol: string, stream: Subscription, now: number) {
        this.requests.delete(stream.request);
        stream.cancelling = undefined;
        stream.retryForget = false;
        stream.request = ++this.sequence;
        stream.deadline = now + Math.min(30_000, STALE_QUOTE_TIMEOUT * 2 ** stream.retries);
        stream.retries++;
        this.requests.set(stream.request, symbol);
        // Resume from fresh quotes only. Never replay historical signals after a gap.
        this.socket.send(JSON.stringify({ ticks: symbol, subscribe: 1, req_id: stream.request }));
    }
}
