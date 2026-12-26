import { type ScannerMarket, watchConsecutivePreview } from '../consecutive-preview';

jest.mock('@/components/shared/utils/config/config', () => ({
    isProduction: () => true,
    WS_SERVERS: { PRODUCTION: 'https://example.invalid/public' },
}));

function createSocket() {
    return {
        send: jest.fn(),
        close: jest.fn(),
        onopen: () => undefined,
        onclose: () => undefined,
        onerror: () => undefined,
        onmessage: jest.fn<void, [{ data: string }]>(),
        emit(message: object) {
            this.onmessage({ data: JSON.stringify(message) });
        },
    };
}

const sockets: ReturnType<typeof createSocket>[] = [];
let stop: () => void;
const publish = jest.fn<void, [readonly ScannerMarket[]]>();

beforeEach(() => {
    jest.useFakeTimers();
    sockets.length = 0;
    jest.spyOn(globalThis, 'WebSocket').mockImplementation(() => {
        const socket = createSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
    });
});

afterEach(() => {
    stop();
    jest.restoreAllMocks();
    jest.useRealTimers();
});

test('subscribes once per selected market and batches continuous quotes with the quoted precision', () => {
    stop = watchConsecutivePreview(['R_10', '1HZ100V', 'R_10'], publish);
    const [socket] = sockets;
    socket.onopen();
    expect(sockets).toHaveLength(1);
    expect(socket.send.mock.calls.map(([raw]) => JSON.parse(raw))).toEqual(
        ['R_10', '1HZ100V'].map((symbol, index) => ({
            ticks_history: symbol,
            count: 10,
            end: 'latest',
            style: 'ticks',
            subscribe: 1,
            req_id: index + 1,
        }))
    );
    socket.emit({ msg_type: 'history', req_id: 1, pip_size: 3, history: { prices: [1.001, 1.12], times: [100, 102] } });
    socket.emit({
        msg_type: 'history',
        echo_req: { ticks_history: '1HZ100V' },
        pip_size: 2,
        history: { prices: [20.54, 20.51, 20.52], times: [100, 102, 103] },
    });
    socket.emit({ msg_type: 'tick', tick: { symbol: 'R_10', quote: 1.999, epoch: 102 } });
    socket.emit({ msg_type: 'tick', tick: { symbol: 'R_10', quote: 1.998, epoch: 101 } });
    socket.emit({ msg_type: 'tick', tick: { symbol: 'R_10', quote: 1.123, epoch: 104 } });
    socket.emit({ msg_type: 'tick', tick: { symbol: 'R_25', quote: 1.234, epoch: 104 } });
    jest.advanceTimersByTime(100);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenLastCalledWith([
        { symbol: 'R_10', digits: [1, 0, 3], updated: expect.any(Number) },
        { symbol: '1HZ100V', digits: [1, 2], updated: expect.any(Number) },
    ]);
});

test('bounds history, discards gaps and invalid quotes, and resumes on fresh digits', () => {
    stop = watchConsecutivePreview(['1HZ10V'], publish);
    const [socket] = sockets;
    socket.onopen();
    const tick = (epoch: number, quote: number | string) =>
        socket.emit({ msg_type: 'tick', tick: { symbol: '1HZ10V', quote, epoch, pip_size: 0 } });
    for (let i = 1; i <= 11; i++) tick(i, 100 + i);
    jest.advanceTimersByTime(100);
    expect(publish.mock.calls[0][0][0].digits).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 0, 1]);
    tick(15, 104);
    jest.advanceTimersByTime(100);
    expect(publish.mock.calls[1][0][0].digits).toEqual([4]);
    tick(16, 'bad');
    jest.advanceTimersByTime(100);
    expect(publish.mock.calls[2][0][0]).toMatchObject({ digits: [], unavailable: true });
    tick(17, 101);
    jest.advanceTimersByTime(100);
    expect(publish.mock.calls[3][0][0].digits).toEqual([1]);
});

test('disconnects and retries once per outage, ignoring events from retired sockets and clearing timers on stop', () => {
    stop = watchConsecutivePreview(['R_10'], publish);
    const [first] = sockets;
    first.onerror();
    first.onclose();
    jest.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
    expect(publish).toHaveBeenLastCalledWith([{ symbol: 'R_10', digits: [], unavailable: true }]);
    first.emit({ msg_type: 'tick', tick: { symbol: 'R_10', epoch: 4, quote: 100, pip_size: 0 } });
    sockets[1].onclose();
    jest.advanceTimersByTime(1999);
    expect(sockets).toHaveLength(2);
    jest.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);
    sockets[2].onopen();
    sockets[2].emit({ msg_type: 'tick', tick: { symbol: 'R_10', epoch: 6, quote: 123, pip_size: 0 } });
    stop();
    jest.advanceTimersByTime(30_000);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(sockets[2].close).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(3);
    expect(jest.getTimerCount()).toBe(0);
});

test('marks a silent connection unavailable and recovers without keeping old digits', () => {
    stop = watchConsecutivePreview(['R_10'], publish);
    sockets[0].onopen();
    sockets[0].emit({ msg_type: 'tick', tick: { symbol: 'R_10', epoch: 6, quote: 123, pip_size: 0 } });
    jest.advanceTimersByTime(8100);
    expect(publish).toHaveBeenLastCalledWith([{ symbol: 'R_10', digits: [], unavailable: true }]);
    jest.advanceTimersByTime(4900);
    expect(sockets).toHaveLength(2);
    sockets[1].onopen();
    sockets[1].emit({ msg_type: 'tick', tick: { symbol: 'R_10', epoch: 8, quote: 124, pip_size: 0 } });
    jest.advanceTimersByTime(100);
    expect(publish).toHaveBeenLastCalledWith([{ symbol: 'R_10', digits: [4], updated: expect.any(Number) }]);
});

test('a slow handshake and first snapshot do not count as stale market time', () => {
    stop = watchConsecutivePreview(['R_10'], publish);
    const [socket] = sockets;
    jest.advanceTimersByTime(18_000);
    expect(socket.close).not.toHaveBeenCalled();
    socket.onopen();
    jest.advanceTimersByTime(10_000);
    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
    socket.emit({ msg_type: 'history', req_id: 1, pip_size: 2, history: { prices: [101.23], times: [100] } });
    jest.advanceTimersByTime(100);
    expect(publish).toHaveBeenLastCalledWith([{ symbol: 'R_10', digits: [3], updated: expect.any(Number) }]);
});

test('replaces only the silent subscription and ignores late quotes from the retired stream', () => {
    stop = watchConsecutivePreview(['R_10', 'R_25'], publish);
    const [socket] = sockets;
    socket.onopen();
    const quote = (req_id: number, symbol: string, epoch: number, price: number) =>
        socket.emit({
            msg_type: 'tick',
            req_id,
            subscription: { id: 'stream-' + req_id },
            tick: { symbol, quote: price, epoch, pip_size: 0 },
        });
    quote(1, 'R_10', 100, 1001);
    quote(2, 'R_25', 100, 1002);
    for (let i = 1; i <= 4; i++) {
        jest.advanceTimersByTime(2000);
        quote(2, 'R_25', 100 + i * 2, 1002 + i);
    }
    jest.advanceTimersByTime(100);
    expect(socket.close).not.toHaveBeenCalled();
    expect(socket.send).toHaveBeenCalledTimes(3);
    expect(JSON.parse(socket.send.mock.calls[2][0])).toEqual({ forget: 'stream-1', req_id: 3 });
    socket.emit({ msg_type: 'forget', forget: 1, req_id: 3 });
    expect(JSON.parse(socket.send.mock.calls[3][0])).toEqual({ ticks: 'R_10', subscribe: 1, req_id: 4 });
    expect(publish).toHaveBeenLastCalledWith([
        { symbol: 'R_10', digits: [], unavailable: true },
        { symbol: 'R_25', digits: [2, 3, 4, 5, 6], updated: expect.any(Number) },
    ]);
    quote(1, 'R_10', 110, 1008);
    quote(4, 'R_10', 110, 1009);
    jest.advanceTimersByTime(100);
    expect(publish).toHaveBeenLastCalledWith([
        { symbol: 'R_10', digits: [9], updated: expect.any(Number) },
        { symbol: 'R_25', digits: [2, 3, 4, 5, 6], updated: expect.any(Number) },
    ]);
});

test('a missing cancellation reply cannot stall recovery or trigger two replacements', () => {
    stop = watchConsecutivePreview(['R_10'], publish);
    const [socket] = sockets;
    socket.onopen();
    socket.emit({
        msg_type: 'tick',
        req_id: 1,
        subscription: { id: 'old' },
        tick: { symbol: 'R_10', quote: 10.21, pip_size: 2, epoch: 100 },
    });
    jest.advanceTimersByTime(8000);
    expect(JSON.parse(socket.send.mock.calls[1][0])).toEqual({ forget: 'old', req_id: 2 });
    jest.advanceTimersByTime(3000);
    expect(JSON.parse(socket.send.mock.calls[2][0])).toEqual({ ticks: 'R_10', subscribe: 1, req_id: 3 });
    socket.emit({ msg_type: 'forget', forget: 1, req_id: 2 });
    socket.emit({ msg_type: 'tick', req_id: 3, tick: { symbol: 'R_10', quote: 10.28, pip_size: 2, epoch: 112 } });
    jest.advanceTimersByTime(1200);
    expect(socket.send).toHaveBeenCalledTimes(3);
    expect(sockets).toHaveLength(1);
    expect(publish).toHaveBeenLastCalledWith([{ symbol: 'R_10', digits: [8], updated: expect.any(Number) }]);
});

test('falls back to live ticks when history is rejected, with backoff between retries', () => {
    stop = watchConsecutivePreview(['R_10'], publish);
    const [socket] = sockets;
    socket.onopen();
    socket.emit({ msg_type: 'history', req_id: 1, error: { code: 'HistoryUnavailable' } });
    jest.advanceTimersByTime(1000);
    expect(JSON.parse(socket.send.mock.calls[1][0])).toEqual({ ticks: 'R_10', subscribe: 1, req_id: 2 });
    socket.emit({ error: { code: 'ServiceUnavailable' }, echo_req: { ticks: 'R_10', req_id: 2 } });
    jest.advanceTimersByTime(1900);
    expect(socket.send).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(100);
    socket.emit({ msg_type: 'tick', req_id: 3, tick: { quote: 10.12, pip_size: 2, epoch: 117 } });
    jest.advanceTimersByTime(100);
    expect(publish).toHaveBeenLastCalledWith([{ symbol: 'R_10', digits: [2], updated: expect.any(Number) }]);
});

test('clearing every selection needs no connection', () => {
    stop = watchConsecutivePreview([], publish);
    expect(publish).toHaveBeenCalledWith([]);
    expect(sockets).toHaveLength(0);
});
