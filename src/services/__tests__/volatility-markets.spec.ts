import { loadHedgeMarkets, loadVolatilityMarkets, primeMarketLists } from '../volatility-markets';

jest.mock('@/components/shared/utils/config/config', () => ({
    isProduction: () => true,
    WS_SERVERS: { PRODUCTION: 'wss://example.invalid' },
}));

const records = [
    { symbol: 'R_10', display_name: 'Volatility 10 Index' },
    { symbol: 'stpRNG', display_name: 'Step Index' },
];

afterEach(() => {
    primeMarketLists([]);
    jest.restoreAllMocks();
    jest.useRealTimers();
});

test('startup metadata serves both market groups without extra sockets', async () => {
    const socket = jest.spyOn(globalThis, 'WebSocket');
    const { signal } = new AbortController();
    primeMarketLists(records);
    const list = await loadVolatilityMarkets(signal);
    expect(list.map(m => m.symbol)).toEqual(['R_10']);
    list.pop();
    expect(await loadHedgeMarkets(signal)).toHaveLength(1);
    expect(await loadHedgeMarkets(signal, 'riseFall')).toEqual([{ symbol: 'stpRNG', name: 'Step Index' }]);
    expect(socket).not.toHaveBeenCalled();
});

test('expired metadata opens a fresh request and honours cancellation', async () => {
    jest.useFakeTimers();
    const socket = jest.spyOn(globalThis, 'WebSocket').mockImplementation(() => ({ close: jest.fn() }) as unknown as WebSocket);
    const controller = new AbortController();
    primeMarketLists(records);
    jest.advanceTimersByTime(60_001);
    const request = loadVolatilityMarkets(controller.signal);
    controller.abort();
    await expect(request).rejects.toThrow('cancelled');
    await expect(loadVolatilityMarkets(controller.signal)).rejects.toThrow('cancelled');
    expect(socket).toHaveBeenCalledTimes(1);
});
