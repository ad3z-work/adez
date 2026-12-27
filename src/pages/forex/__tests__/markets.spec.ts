import { act, renderHook } from '@testing-library/react';
import { describeMarket, pairs, useMarkets } from '../use-market';

jest.mock('@/components/shared/utils/config/config', () => ({
    isProduction: () => true,
    WS_SERVERS: { PRODUCTION: 'wss://example.invalid' },
}));

test('one connection handles out-of-order markets, isolates failures and survives chart changes', () => {
    const sent: { req_id: number; ticks_history?: string; style?: string }[] = [];
    const socket = {
        readyState: 1, send: (text: string) => sent.push(JSON.parse(text)), close: jest.fn(),
        onopen: jest.fn(), onmessage: jest.fn(),
    };
    const original = globalThis.WebSocket;
    const mock = Object.assign(jest.fn(() => socket), { OPEN: 1 });
    globalThis.WebSocket = mock as unknown as typeof WebSocket;
    try {
        const { result, rerender, unmount } = renderHook((pair: string) => useMarkets(pair, 0, 300), { initialProps: pairs[0] });
        act(() => {
            socket.onopen();
            const reply = (data: object) => socket.onmessage({ data: JSON.stringify(data) });
            reply({ req_id: sent.shift()!.req_id, active_symbols: pairs.map(code => ({
                underlying_symbol: 'frx' + code, pip_size: 0.01, exchange_is_open: 0,
            })) });
            while (sent.length) {
                expect(sent.length).toBeLessThanOrEqual(6);
                const job = sent.pop()!;
                const n = pairs.indexOf(job.ticks_history!.slice(3)) + 1;
                reply({ req_id: job.req_id, candles: n === 3 ? [] : [{ epoch: 60, open: n, low: n, high: n, close: n }] });
            }
        });
        expect(Object.keys(result.current)).toHaveLength(pairs.length);
        expect(result.current.USDJPY.error).toBeTruthy();
        expect(describeMarket(result.current.EURUSD).last?.close).toBe(2);
        expect(describeMarket(result.current.XAUUSD).actionable).toBeFalsy();
        rerender('EURUSD');
        expect(mock).toHaveBeenCalledTimes(1);
        unmount();
        expect(socket.close).toHaveBeenCalled();
    } finally {
        globalThis.WebSocket = original;
    }
});
