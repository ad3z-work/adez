import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { DigitEntrySession } from '../digit-entry.service';

jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({
    api_base: { api: { connection: { readyState: 1 }, send: jest.fn() }, is_running: false },
}));
jest.mock('@/external/bot-skeleton/services/api/observables/connection-status-stream', () => ({
    authData$: { getValue: jest.fn() },
}));
jest.mock('@/components/shared/utils/config/config', () => ({
    isProduction: () => true,
    WS_SERVERS: { PRODUCTION: 'wss://example.invalid' },
}));
jest.mock('@/components/shared/utils/currency/currency', () => ({ getDecimalPlaces: () => 2 }));
jest.mock('../ai-run-lock', () => ({ acquireAiRun: () => jest.fn() }));

test.each([
    {
        name: 'Digit Entry Fast execution',
        settings: { fastExecution: true },
        digits: [2, 3, 3, 2, 3],
        other: [2, 3],
        nextStake: 2,
    },
    {
        name: 'Consecutive Reverse',
        settings: { consecutive: true, reverseStreak: true, streakLength: 5 },
        digits: [1, 3, 5, 7, 9, 1],
        other: [1, 3, 5, 7, 9],
        nextStake: 2,
    },
    {
        name: 'Consecutive Both',
        settings: { consecutive: true, bothParities: true },
        digits: [2, 4, 6, 8],
        other: [1, 3, 5],
        nextStake: 1,
    },
    {
        name: 'Consecutive Both Over 4 and Under 5',
        settings: { consecutive: true, bothBarriers: true },
        digits: [5, 6, 7, 8],
        other: [1, 2, 4],
        nextStake: 1,
        expectedContract: 'DIGITOVER',
    },
    {
        name: 'Consecutive All four',
        settings: { consecutive: true, allContracts: true },
        digits: [6, 8, 6],
        other: [1, 2, 3],
        nextStake: 1,
        expectedPair: ['DIGITEVEN', 'DIGITOVER'],
    },
    {
        name: 'Consecutive Continue Volatility 1s long run',
        settings: { consecutive: true, reverseStreak: false, streakLength: 5, multiplier: 2.1, stopLoss: 200 },
        digits: Array<number>(124).fill(4),
        other: [0, 2, 4, 6, 8],
        nextStake: 1,
        longRun: true,
    },
    {
        name: 'Consecutive Reverse Volatility 1s long run',
        settings: { consecutive: true, reverseStreak: true, streakLength: 5, multiplier: 1, stopLoss: 200 },
        digits: Array<number>(124).fill(1),
        other: [1, 3, 5, 7, 9],
        nextStake: 1,
        longRun: true,
    },
])(
    '$name skips another market while sizing orders on the active market',
    async ({ name, settings, digits, other, nextStake, longRun, expectedContract, expectedPair }) => {
        jest.useFakeTimers();
        const feed = { send: jest.fn(), onmessage: jest.fn<void, [{ data: string }]>() };
        const socket = jest.spyOn(globalThis, 'WebSocket').mockImplementation(() => feed as unknown as WebSocket);
        Object.defineProperty(socket, 'OPEN', { value: 1, configurable: true });
        const send = jest.mocked(api_base.api.send);
        if (longRun)
            Object.assign(api_base.api, { onMessage: () => ({ subscribe: () => ({ unsubscribe: jest.fn() }) }) });
        send.mockClear();
        send.mockImplementation(() => new Promise(() => undefined));
        const account = `VRTC-${name}`;
        const activeSymbol = longRun ? '1HZ100V' : 'R_100';
        (authData$.getValue as jest.Mock).mockReturnValue({ loginid: account });

        try {
            const session = new DigitEntrySession(() => undefined);
            session.start(
                {
                    symbols: [activeSymbol, 'R_50'],
                    contract: 'DIGITEVEN',
                    entry: 3,
                    fastExecution: true,
                    stake: 1,
                    multiplier: 2,
                    after: 1,
                    takeProfit: 10,
                    stopLoss: 10,
                    ...settings,
                },
                account,
                'USD'
            );
            feed.onmessage({
                data: JSON.stringify({
                    msg_type: 'active_symbols',
                    active_symbols: [{ symbol: activeSymbol }, { symbol: 'R_50' }],
                }),
            });
            const split = settings.consecutive ? (settings.streakLength ?? 3) : 2;
            const ticks = [
                ...digits.slice(0, split).map(digit => [activeSymbol, digit] as const),
                ...other.map(digit => ['R_50', digit] as const),
                ...digits.slice(split).map(digit => [activeSymbol, digit] as const),
            ];
            const epochs = new Map<string, number>();
            for (const [symbol, digit] of ticks) {
                if (longRun && symbol === activeSymbol) {
                    jest.advanceTimersByTime(1_000);
                    await Promise.resolve();
                }
                const epoch = (epochs.get(symbol) ?? 0) + (symbol.startsWith('1HZ') ? 1 : 2);
                epochs.set(symbol, epoch);
                feed.onmessage({
                    data: JSON.stringify({
                        msg_type: 'tick',
                        tick: { symbol, quote: 1000 + digit, pip_size: 0, epoch },
                    }),
                });
            }

            const requests = send.mock.calls
                .map(([request]) => request)
                .filter((request): request is object => typeof request === 'object' && request !== null);
            const orders = requests.filter(request => 'buy' in request);
            expect(orders.slice(0, 2)).toEqual([
                expect.objectContaining({
                    buy: '1',
                    price: 1,
                    parameters: expect.objectContaining({ underlying_symbol: activeSymbol }),
                }),
                expect.objectContaining({
                    buy: '1',
                    price: nextStake,
                    parameters: expect.objectContaining({ underlying_symbol: activeSymbol }),
                }),
            ]);
            expect(orders).toHaveLength(longRun ? 120 : 2);
            if (expectedContract) {
                expect(orders[0]).toMatchObject({ parameters: { contract_type: expectedContract, barrier: '4' } });
            }
            if (expectedPair) {
                expect(orders).toMatchObject(expectedPair.map(contract_type => ({ parameters: { contract_type } })));
                expect(session.getSnapshot()).toMatchObject({
                    activeMarket: activeSymbol,
                    openOrders: 2,
                    outstandingStake: 2,
                    markets: expect.arrayContaining([
                        expect.objectContaining({
                            symbol: activeSymbol,
                            digits,
                            progress: { primary: 3, secondary: 3 },
                        }),
                    ]),
                });
            }
            if (longRun) {
                expect(requests.filter(request => 'proposal_open_contract' in request)).toHaveLength(1);
                expect(session.getSnapshot().blockedEntries.cooldown).toBe(0);
                expect(session.getSnapshot().markets[0].digits).toEqual(digits.slice(-10));
            }
            expect(session.getSnapshot().trades).toBe(0);
            expect(session.getSnapshot().blockedEntries.activeOrder).toBe(1);
        } finally {
            jest.clearAllTimers();
            jest.useRealTimers();
            socket.mockRestore();
        }
    }
);

test('the running scanner isolates interrupted streaks, ignores duplicate ticks, and clears stale digits on disconnect', () => {
    jest.useFakeTimers();
    const feed = {
        send: jest.fn(),
        close: jest.fn(),
        onmessage: jest.fn<void, [{ data: string }]>(),
        onclose: () => undefined,
    };
    const socket = jest.spyOn(globalThis, 'WebSocket').mockImplementation(() => feed as unknown as WebSocket);
    Object.defineProperty(socket, 'OPEN', { value: 1, configurable: true });
    const account = 'VRTC-scanner-gaps';
    (authData$.getValue as jest.Mock).mockReturnValue({ loginid: account });
    const send = jest.mocked(api_base.api.send);
    send.mockImplementation(() => new Promise(() => undefined));
    const session = new DigitEntrySession(() => undefined);
    const symbols = ['1HZ10V', 'R_25'];
    const tick = (index: number, epoch: number, quote: number | string) => {
        feed.onmessage({
            data: JSON.stringify({
                msg_type: 'tick',
                tick: { symbol: symbols[index], epoch, quote, pip_size: 2 },
            }),
        });
    };
    try {
        session.start(
            {
                symbols,
                consecutive: true,
                streakLength: 3,
                contract: 'DIGITEVEN',
                entry: 0,
                stake: 1,
                multiplier: 2.1,
                after: 1,
                takeProfit: 10,
                stopLoss: 10,
            },
            account,
            'USD'
        );
        feed.onmessage({
            data: JSON.stringify({ msg_type: 'active_symbols', active_symbols: symbols.map(symbol => ({ symbol })) }),
        });
        tick(0, 100, 10.12);
        tick(0, 101, 10.14);
        tick(0, 101, 10.16);
        tick(0, 100, 10.18);
        tick(1, 100, 10.12);
        tick(1, 102, 10.14);
        jest.advanceTimersByTime(250);
        const beforeGap = session.getSnapshot();
        expect(beforeGap.markets.map(market => market.digits)).toEqual([
            [2, 4],
            [2, 4],
        ]);

        tick(0, 103, 10.16);
        jest.advanceTimersByTime(250);
        expect(session.getSnapshot().markets.map(market => market.digits)).toEqual([[6], [2, 4]]);
        expect(beforeGap.markets[0].digits).toEqual([2, 4]);
        expect(send).not.toHaveBeenCalled();

        tick(0, 104, 'invalid');
        tick(1, 104, 10.1);
        expect(session.getSnapshot().markets[0]).toMatchObject({ digits: [], unavailable: true });
        expect(session.getSnapshot().markets[1]).toMatchObject({ digits: [2, 4, 0], progress: { primary: 3 } });
        expect(session.getSnapshot()).toMatchObject({ activeMarket: 'R_25', openOrders: 1, outstandingStake: 1 });
        tick(1, 110, 10.13);
        jest.advanceTimersByTime(250);
        expect(session.getSnapshot().history[0].nextTick).toBeUndefined();
        expect(session.getSnapshot().markets[1].digits).toEqual([3]);
        session.clearHistory(account);
        expect(session.getSnapshot()).toMatchObject({ history: [], openOrders: 1, outstandingStake: 1 });
        feed.onclose();
        expect(session.getSnapshot().markets.every(market => market.unavailable && !market.digits.length)).toBe(true);
    } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
        socket.mockRestore();
    }
});
