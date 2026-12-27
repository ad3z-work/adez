import { useEffect, useRef, useState } from 'react';
import { isProduction, WS_SERVERS } from '@/components/shared/utils/config/config';
import { candles, periods, review, type Frames, type Quotes } from './analysis';

export const pairs = ['XAUUSD', 'EURUSD', 'USDJPY', 'GBPUSD', 'AUDUSD', 'USDCAD', 'USDCHF', 'NZDUSD', 'EURJPY', 'GBPJPY', 'EURGBP'];

type Snapshot = { frames: Frames; open: boolean; pip: number; updated: number; analysis: ReturnType<typeof review> };
type Row = { snapshot?: Snapshot; error?: string };
type SymbolInfo = { underlying_symbol: string; exchange_is_open: number; is_trading_suspended: number; pip_size: number };
type Response = { req_id: number; history?: Quotes; candles?: unknown; error?: { message: string }; active_symbols?: SymbolInfo[] };

export function describeMarket(row: Row = {}, now = Date.now()) {
    const { snapshot, error } = row;
    const analysis = snapshot?.analysis;
    const bars = snapshot?.frames[300];
    const last = bars?.[bars.length - 1];
    const result = analysis?.base.result;
    const plan = result?.plan;
    const fresh = snapshot?.open && Math.floor(snapshot.updated / 60000) === Math.floor(now / 60000) &&
        now - snapshot.updated < 30000 && last && last.epoch <= now / 1000 && now / 1000 - last.epoch < 300 && !error;
    const reached = plan && last && last.epoch > result.last.epoch &&
        (plan.side === 'Long' ? last.high >= plan.entry : last.low <= plan.entry);
    const actionable = fresh && !analysis?.reason && plan && !reached && last.epoch - result.last.epoch === 300;
    const status = error ? 'Unavailable' : !snapshot ? 'Connecting…' : !snapshot.open ? 'Market closed' : fresh ? 'Market open' : 'Delayed';
    const format = (value: number) => value.toFixed(Math.max(0, Math.round(-Math.log10(snapshot?.pip ?? 0.01))));
    return { snapshot, error, last, analysis, result, plan, fresh, reached, actionable, status, format };
}

export function useMarkets(pair: string, retry: number, seconds: number) {
    const focus = useRef({ pair, seconds });
    useEffect(() => { focus.current = { pair, seconds }; }, [pair, seconds]);
    const [rows, setRows] = useState<Record<string, Row>>({});
    useEffect(() => {
        let stopped = false;
        let socket: WebSocket | undefined;
        let timer: ReturnType<typeof setTimeout>;
        let sequence = 0;
        const cache = new Map<string, Snapshot>();
        const pending = new Map<number, (data: Response) => void>();
        const queue: (() => void)[] = [];
        function close() {
            clearTimeout(timer);
            queue.length = 0;
            pending.clear();
            if (socket) {
                socket.onclose = socket.onmessage = socket.onopen = null;
                socket.close();
                socket = undefined;
            }
        }
        function fail(message: string) {
            close();
            setRows(Object.fromEntries(pairs.map(code => [code, { snapshot: cache.get(code), error: message }])));
            if (!stopped) timer = setTimeout(connect, 30000);
        }
        function send(body: object, done: (data: Response) => void) {
            const id = ++sequence;
            pending.set(id, done);
            socket!.send(JSON.stringify({ ...body, req_id: id }));
        }
        function readSymbols() {
            if (!socket || socket.readyState !== WebSocket.OPEN) return fail('Feed disconnected.');
            clearTimeout(timer);
            timer = setTimeout(() => fail('Market data timed out.'), 30000);
            send({ active_symbols: 'brief' }, data => {
                if (!Array.isArray(data.active_symbols)) return fail('Could not load instruments.');
                const instruments = new Map(data.active_symbols.map(item => [item.underlying_symbol, item]));
                let anyOpen = false;
                const selected = focus.current;
                for (const code of [selected.pair, ...pairs.filter(item => item !== selected.pair)]) {
                    const symbol = 'frx' + code;
                    const info = instruments.get(symbol);
                    const publish = (row: Row) => setRows(old => ({ ...old, [code]: row }));
                    const pip = Number(info?.pip_size);
                    if (!info || !(pip > 0 && pip <= 1)) {
                        publish({ error: 'Instrument unavailable on Deriv.' });
                        continue;
                    }
                    const open = Boolean(Number(info.exchange_is_open)) && !Number(info.is_trading_suspended);
                    anyOpen ||= open;
                    const old = cache.get(code);
                    if (!open && old && !old.open && Date.now() - old.updated < 300000) {
                        publish({ snapshot: old });
                        continue;
                    }
                    if (!open && old?.open) publish({ error: 'Market closed. Updating history.' });
                    const frames: Frames = old?.open === open ? { ...old.frames } : {};
                    const due = periods.filter(n => {
                        const bars = frames[n];
                        return !open || !bars?.length || n <= 300 || (selected.pair === code && selected.seconds === n)
                            || Date.now() / 1000 >= bars[bars.length - 1].epoch + n;
                    });
                    let remaining = due.length + 1;
                    let history: Quotes | undefined;
                    let error = '';
                    let updated = 0;
                    for (const id of [...due, 1]) {
                        queue.push(() => {
                            updated ||= Date.now();
                            const options = id === 1 ? { style: 'ticks', count: 1500 }
                                : { style: 'candles', granularity: id, count: 150 };
                            send({ ticks_history: symbol, ...options, end: 'latest', adjust_start_time: 1 }, reply => {
                                if (id === 1) history = reply.history;
                                else {
                                    frames[id] = candles(reply.candles);
                                    if (!frames[id].length) error = reply.error?.message || 'Missing price history.';
                                }
                                if (--remaining) return;
                                if (error) return publish({ error });
                                const snapshot = { frames, open, pip, updated, analysis: review(frames, history, pip, updated / 1000, open) };
                                cache.set(code, snapshot);
                                publish({ snapshot });
                            });
                        });
                    }
                }
                clearTimeout(timer);
                timer = setTimeout(() => fail('Scan timed out.'), 45000);
                delay = anyOpen ? 15000 : 60000;
            });
        }
        let delay = 15000;
        function connect() {
            if (stopped || document.hidden) return;
            const endpoint = isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING;
            const source = new WebSocket(endpoint.replace('https:', 'wss:'));
            socket = source;
            timer = setTimeout(() => fail('Connection timed out.'), 15000);
            source.onopen = readSymbols;
            source.onclose = () => fail('Market feed disconnected.');
            source.onmessage = event => {
                if (source !== socket || stopped) return;
                try {
                    const data: Response = JSON.parse(event.data);
                    const done = pending.get(data.req_id);
                    if (!done) return;
                    pending.delete(data.req_id);
                    done(data);
                    if (!socket) return;
                    // Bound concurrent downloads without opening one socket per instrument.
                    while (queue.length && pending.size < 6) queue.shift()!();
                    if (pending.size) return;
                    clearTimeout(timer);
                    if (delay === 60000) close();
                    timer = setTimeout(delay === 60000 ? connect : readSymbols, delay);
                } catch {
                    fail('Invalid market response.');
                }
            };
        }
        function restart() {
            close();
            setRows({});
            connect();
        }
        document.addEventListener('visibilitychange', restart);
        restart();
        return () => {
            stopped = true;
            document.removeEventListener('visibilitychange', restart);
            close();
        };
    }, [retry]);
    return rows;
}
