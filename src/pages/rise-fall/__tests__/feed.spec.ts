import { watch } from '../feed';

jest.mock('@/components/shared/utils/config/config', () => ({
    isProduction: () => true, WS_SERVERS: { PRODUCTION: 'wss://example.test' },
}));

const original = global.WebSocket;
class Socket {
    static OPEN = 1;
    static sockets: Socket[] = [];
    readyState = 1;
    send = jest.fn();
    close = jest.fn();
    onclose!: () => void;
    onmessage!: (e: { data: string }) => void;
    constructor() { Socket.sockets.push(this); }
    tick(epoch: number) {
        jest.setSystemTime(epoch * 1000);
        this.onmessage({ data: JSON.stringify({ ohlc: { symbol: 'R_100', granularity: 60, epoch,
            open_time: Math.floor(epoch / 60) * 60, open: '1', high: '2', low: '1', close: '2', pip_size: 2 } }) });
    }
}
beforeEach(() => {
    jest.useFakeTimers();
    Socket.sockets = [];
    global.WebSocket = Socket as unknown as typeof WebSocket;
});
afterEach(() => { global.WebSocket = original; jest.useRealTimers(); });

test('reconnects once, ignores the dead socket and skips the missed opening', () => {
    const boundary = jest.fn();
    const fail = jest.fn();
    const stop = watch('R_100', jest.fn(), boundary, fail);
    const first = Socket.sockets[0];
    first.tick(118);
    first.onclose();
    first.onclose();
    jest.advanceTimersByTime(1000);
    expect(fail).toHaveBeenCalledTimes(1);
    const second = Socket.sockets[1];
    first.tick(120);
    second.tick(120);
    expect(boundary).not.toHaveBeenCalled();
    second.tick(178);
    second.tick(180);
    expect(boundary).toHaveBeenCalledTimes(1);
    second.onclose();
    stop();
    jest.advanceTimersByTime(20000);
    expect(Socket.sockets).toHaveLength(2);
});

test('pings active feeds and reconnects a stalled feed', () => {
    const stop = watch('R_100', jest.fn(), jest.fn(), jest.fn());
    const socket = Socket.sockets[0];
    for (let i = 0; i < 16; i++) {
        socket.tick(120 + i * 2);
        jest.advanceTimersByTime(2000);
    }
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ ping: 1 }));
    jest.advanceTimersByTime(12000);
    expect(Socket.sockets).toHaveLength(2);
    stop();
});

function forexTick(socket: Socket, epoch: number, close: number) {
    jest.setSystemTime(epoch * 1000);
    socket.onmessage({ data: JSON.stringify({ ohlc: { symbol: 'frxXAUUSD', granularity: 300, epoch,
        open_time: Math.floor(epoch / 300) * 300, open: '10', high: '12', low: '8', close: String(close), pip_size: 2 } }) });
}

test('the last same-second update sets the color, with only one signal per opening', () => {
    const boundary = jest.fn();
    const stop = watch('frxXAUUSD', jest.fn(), boundary, jest.fn(), 300);
    const socket = Socket.sockets[0];
    forexTick(socket, 599, 11);
    forexTick(socket, 599, 9);
    forexTick(socket, 600, 11);
    forexTick(socket, 600, 9);
    forexTick(socket, 599, 11);
    expect(boundary).toHaveBeenCalledTimes(1);
    expect(boundary).toHaveBeenCalledWith(expect.objectContaining({ epoch: 300, open: 10, close: 9 }), 599, 600, 600, 10);
    stop();
});

test.each([[300, 600, 1], [300, 601, 1], [60, 600, 0], [300, 615, 0]])(
    'reconnect checks history epoch %i and first live time %i before signaling', (epoch, tick, expected) => {
        const boundary = jest.fn();
        const stop = watch('frxXAUUSD', jest.fn(), boundary, jest.fn(), 300);
        Socket.sockets[0].onclose();
        jest.advanceTimersByTime(1000);
        const socket = Socket.sockets[1];
        const bar = { epoch, open: 10, close: 9, high: 12, low: 8 };
        socket.onmessage({ data: JSON.stringify({ candles: [bar, { ...bar, epoch: 600, close: 11 }] }) });
        forexTick(socket, tick, 11);
        forexTick(socket, tick, 11);
        expect(boundary).toHaveBeenCalledTimes(expected);
        if (expected) expect(boundary).toHaveBeenCalledWith(bar, null, tick, 600, 10);
        stop();
    }
);
