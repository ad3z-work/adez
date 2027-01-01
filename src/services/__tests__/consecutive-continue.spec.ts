import { Subject } from 'rxjs';
import { DigitEntrySession, type DigitEntrySettings } from '../digit-entry.service';
import type { DigitContract } from '../digit-entry-rules';

type Request = {
    buy?: string;
    parameters?: { contract_type: DigitContract; underlying_symbol: string };
    price?: number;
};
const mockSend = jest.fn<Promise<unknown>, [Request]>();
let mockMessages: Subject<{ data: object }>;
let mockAccount = '';

jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({
    api_base: {
        is_running: false,
        api: {
            connection: { readyState: 1 },
            send: (request: Request) => mockSend(request),
            onMessage: () => mockMessages,
        },
    },
}));
jest.mock('@/external/bot-skeleton/services/api/observables/connection-status-stream', () => ({
    authData$: { getValue: () => ({ loginid: mockAccount }) },
}));
jest.mock('@/components/shared/utils/config/config', () => ({
    isProduction: () => true,
    WS_SERVERS: { PRODUCTION: 'wss://example.invalid' },
}));
jest.mock('@/components/shared/utils/currency/currency', () => ({ getDecimalPlaces: () => 2 }));
jest.mock('../ai-run-lock', () => ({ acquireAiRun: () => jest.fn() }));

const first = '1HZ10V';
const other = '1HZ50V';

function start(overrides: Partial<DigitEntrySettings> = {}, acknowledge = false, symbolDelay = 0) {
    mockAccount = expect.getState().currentTestName;
    let id = 0;
    mockSend.mockImplementation(request => {
        if (!request.buy) return Promise.resolve({ subscription: { id: 'settlements' } });
        if (acknowledge) return Promise.resolve({ buy: { contract_id: ++id, buy_price: request.price } });
        return new Promise(() => undefined);
    });
    const feed = { send: jest.fn(), close: jest.fn(), onmessage: jest.fn<void, [{ data: string }]>() };
    const socket = jest.spyOn(globalThis, 'WebSocket').mockImplementation(() => feed as unknown as WebSocket);
    Object.defineProperty(socket, 'OPEN', { value: 1, configurable: true });
    const session = new DigitEntrySession(() => undefined);
    const symbols = [first, other];
    session.start(
        {
            symbols,
            contract: 'DIGITODD',
            consecutive: true,
            reverseStreak: false,
            streakLength: 3,
            entry: 0,
            stake: 1,
            multiplier: 2.1,
            after: 1,
            stopLoss: 100,
            takeProfit: 50,
            ...overrides,
        },
        mockAccount,
        'USD'
    );
    const emit = (message: object) => feed.onmessage({ data: JSON.stringify(message) });
    if (symbolDelay) jest.advanceTimersByTime(symbolDelay);
    emit({ msg_type: 'active_symbols', active_symbols: symbols.map(symbol => ({ symbol })) });
    const epochs = new Map<string, number>();
    const tick = (digit: number, symbol = first) => {
        const epoch = (epochs.get(symbol) ?? 0) + 1;
        epochs.set(symbol, epoch);
        emit({ msg_type: 'tick', tick: { symbol, pip_size: 0, quote: 1000 + digit, epoch } });
    };
    const orders = () => mockSend.mock.calls.map(([order]) => order).filter(order => order.buy);
    const settle = async (contract_id: number, profit: number) => {
        await jest.advanceTimersByTimeAsync(0);
        mockMessages.next({
            data: {
                subscription: { id: 'settlements' },
                proposal_open_contract: { contract_id, profit, is_sold: 1 },
            },
        });
        await jest.advanceTimersByTimeAsync(0);
    };
    return { session, tick, orders, settle, feed };
}

beforeEach(() => {
    jest.useFakeTimers();
    mockMessages = new Subject<{ data: object }>();
    mockSend.mockReset();
});

afterEach(() => {
    mockMessages.complete();
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
});

test.each([1, 2])('carry losses into the next streak and reset only on a win after recovery digit %i', exit => {
    const { tick, orders } = start({ contract: 'DIGITEVEN', streakEntry: 'recover' });
    for (const digit of [2, 4, 6, 8, 0, 1, 2, 4, 6, 3, exit]) tick(digit);
    expect(orders().map(order => [order.parameters.contract_type, order.price])).toEqual([
        ['DIGITEVEN', 1], ['DIGITEVEN', 1], ['DIGITODD', 2.1],
    ]);
    tick(2);
    tick(4);
    expect(orders()).toHaveLength(3);
    tick(6);
    expect(orders()[3]).toMatchObject({ price: exit === 1 ? 1 : 4.41, parameters: { contract_type: 'DIGITEVEN' } });
    for (const digit of [8, 1, 2, 4, 6]) tick(digit);
    expect(orders().slice(4).map(order => order.price)).toEqual([1]);
});

test('late losses in reverse settlement order preserve the progression until a recovery wins', async () => {
    const { tick, orders, settle } = start({ streakEntry: 'recover' }, true);
    for (const digit of [1, 3, 5, 2, 7]) tick(digit);
    await settle(2, -2.1);
    await settle(1, -1);
    for (const digit of [1, 3, 5, 2, 4, 1, 3, 5]) tick(digit);
    expect(orders().map(order => order.price)).toEqual([1, 2.1, 4.41, 9.26, 1]);
});

test('live losses transfer across markets before any buy reply while recovery stays on the originating market', () => {
    const { tick, orders, session } = start({ streakEntry: 'recover' });
    for (const digit of [1, 3, 5]) tick(digit);
    for (const digit of [1, 3, 5]) tick(digit, other);
    expect(orders()).toHaveLength(1);
    tick(2);
    tick(2, other);
    tick(7);
    expect(session.getSnapshot()).toMatchObject({ openOrders: 2, outstandingStake: 3.1 });
    for (const digit of [1, 3, 5, 2, 4]) tick(digit, other);
    for (const digit of [1, 3, 5]) tick(digit);
    expect(orders().map(order => [order.parameters.underlying_symbol, order.price])).toEqual([
        [first, 1], [first, 2.1], [other, 4.41], [other, 9.26], [first, 1],
    ]);
});

test('a live loss on Continue sizes the next market without waiting for a buy reply', () => {
    const { tick, orders } = start();
    for (const digit of [1, 3, 5, 2]) tick(digit);
    for (const digit of [1, 3, 5]) tick(digit, other);
    expect(orders()[1]).toMatchObject({ price: 2.1, parameters: { underlying_symbol: other } });
});

test('recovery off waits after both wins and losses', () => {
    const { tick, orders } = start({ streakEntry: 'single' });
    for (const digit of [1, 3, 5, 7, 9, 0, 1, 3, 5, 2]) tick(digit);
    expect(orders().map(order => order.price)).toEqual([1, 1]);
});

test.each([
    { contract: 'DIGITODD', wins: [1, 3, 5, 7, 9], loss: 2 },
    { contract: 'DIGITEVEN', wins: [0, 2, 4, 6, 8], loss: 3 },
    { contract: 'DIGITOVER', wins: [5, 6, 7, 8, 9], loss: 4 },
    { contract: 'DIGITUNDER', wins: [4, 3, 2, 1, 0], loss: 5 },
] as const)(
    'Continue $contract trades each win and waits for a fresh streak after a loss with no purchase replies',
    ({ contract, wins, loss }) => {
        const { session, tick, orders } = start({ contract });
        const counts = [...wins, loss, ...wins.slice(0, 4)].map(digit => {
            tick(digit);
            return orders().length;
        });
        expect(counts).toEqual([0, 0, 1, 2, 3, 3, 3, 3, 4, 5]);
        expect(orders().map(order => order.price)).toEqual([1, 1, 1, 2.1, 1]);
        expect(orders().every(order => order.parameters.contract_type === contract)).toBe(true);
        expect(session.getSnapshot()).toMatchObject({ running: true, trades: 0, openOrders: 5 });
        session.stop();
        tick(wins[4]);
        expect(orders()).toHaveLength(5);
    }
);

test('an early win keeps the market through the next tick and a loss releases it once settled', async () => {
    const { tick, orders, settle, session } = start({}, true);
    for (const digit of [1, 3, 5]) tick(digit);
    await settle(1, 0.9);
    expect(session.getSnapshot()).toMatchObject({ wins: 1, openOrders: 0, activeMarket: first });
    for (const digit of [1, 3, 5]) tick(digit, other);
    tick(7);
    expect(orders().map(order => order.parameters.underlying_symbol)).toEqual([first, first]);
    tick(2);
    await settle(2, -1);
    expect(session.getSnapshot()).toMatchObject({ activeMarket: undefined, lostTrades: 1 });
    tick(9, other);
    expect(orders()[2].parameters.underlying_symbol).toBe(other);
});

test('a delayed loss for an old streak cannot reset the newer streak', async () => {
    const { tick, orders, settle } = start({}, true);
    for (const digit of [1, 3, 5, 2, 7, 9, 1]) tick(digit);
    await settle(1, -1);
    tick(3);
    expect(orders().map(order => order.price)).toEqual([1, 2.1, 1]);
    await settle(2, -2.1);
    tick(5);
    tick(7);
    expect(orders()).toHaveLength(3);
    tick(9);
    expect(orders()).toHaveLength(4);
});

test.each([false, true])(
    'a purchase timeout does not interrupt fresh one-second ticks (reverse=%s)',
    async reverseStreak => {
        const { session, tick, orders } = start({
            reverseStreak,
            multiplier: reverseStreak ? 2 : 2.1,
            stopLoss: 100_000,
        });
        for (let i = 0; i < 18; i++) {
            await jest.advanceTimersByTimeAsync(1000);
            tick(reverseStreak ? 6 : 7);
            tick(reverseStreak ? 4 : 9, other);
        }
        expect(session.getSnapshot().history.some(trade => trade.status === 'unconfirmed')).toBe(true);
        expect(orders()).toHaveLength(16);
        expect(orders()[1].price).toBe(reverseStreak ? 2 : 1);
        expect(orders().every(order => order.parameters.underlying_symbol === first)).toBe(true);
        expect(session.getSnapshot().blockedEntries.unconfirmedOrder).toBe(0);
    }
);

test.each([false, true])(
    'a stalled feed breaks the streak even with adjacent timestamps (reverse=%s)',
    async reverseStreak => {
        const { tick, orders } = start({ reverseStreak });
        const digit = reverseStreak ? 2 : 3;
        for (let i = 0; i < 3; i++) tick(digit);
        await jest.advanceTimersByTimeAsync(12000);
        tick(digit);
        tick(digit);
        expect(orders()).toHaveLength(1);
        tick(digit);
        expect(orders()).toHaveLength(2);
    }
);

test('a running bot resubscribes a stalled market without breaking the healthy market or replaying old ticks', () => {
    const { session, tick, orders, feed } = start();
    tick(3);
    tick(5);
    for (let i = 0; i < 7; i++) {
        jest.advanceTimersByTime(1000);
        tick(2, other);
    }
    jest.advanceTimersByTime(1000);
    expect(feed.send.mock.calls.map(([raw]) => JSON.parse(raw).ticks)).toEqual([first, other, first]);
    expect(session.getSnapshot().markets[1].digits).toHaveLength(7);
    tick(7);
    tick(9);
    expect(orders()).toHaveLength(0);
    tick(1);
    expect(orders()).toHaveLength(1);
});

test('slow market discovery still gives first quotes their full startup allowance', () => {
    const { tick, orders, feed } = start({}, false, 19000);
    jest.advanceTimersByTime(5000);
    expect(feed.close).not.toHaveBeenCalled();
    for (const digit of [1, 3, 5]) tick(digit);
    expect(orders()).toHaveLength(1);
});

test('All four continues the winning range when parity loses', () => {
    const { tick, orders } = start({ allContracts: true });
    for (const digit of [5, 7, 9, 6, 8]) tick(digit);
    expect(orders().map(order => order.parameters.contract_type)).toEqual([
        'DIGITODD',
        'DIGITOVER',
        'DIGITOVER',
        'DIGITOVER',
    ]);
});

test('Continue reserves unresolved stakes and respects the configured stop-loss budget', () => {
    const { tick, orders, session } = start({ stopLoss: 2 });
    for (const digit of [1, 3, 5, 7, 9]) tick(digit);
    jest.advanceTimersByTime(250);
    expect(orders()).toHaveLength(2);
    expect(session.getSnapshot()).toMatchObject({ outstandingStake: 2, blockedEntries: { riskLimit: 1 } });
});

test('Alternating waits for settlement and a fresh tick, then wraps to the first market', async () => {
    const { tick, orders, settle, session } = start({ rotateAfterLosses: 0, streakLength: 1 }, true);
    tick(3, other);
    expect(orders()).toHaveLength(0);
    tick(1);
    tick(3);
    tick(5, other);
    expect(orders()).toHaveLength(1);
    await settle(1, 0.9);
    tick(7);
    expect(orders()).toHaveLength(1);
    tick(9, other);
    await settle(2, -1);
    tick(1);
    expect(orders().map(order => order.parameters.underlying_symbol)).toEqual([first, other, first]);
    expect(orders()[2].price).toBe(2.1);
    session.stop();
});

test.each([1, 2])('Alternating switches after %i consecutive losses and resets on wins', async count => {
    const { tick, orders, settle, session } = start({ rotateAfterLosses: count, streakLength: 1 }, true);
    const outcomes = count === 1 ? [1, -1] : [-1, 1, -1, -1];
    for (const [index, profit] of outcomes.entries()) {
        tick(3, other);
        tick(3);
        expect(orders()[index].parameters.underlying_symbol).toBe(first);
        await settle(index + 1, profit);
    }
    tick(7, other);
    expect(orders()[outcomes.length].parameters.underlying_symbol).toBe(other);
    session.stop();
});

test('Alternating uses the net result of both contracts even with out-of-order settlements', async () => {
    const { tick, orders, settle, session } = start({ rotateAfterLosses: 1, streakLength: 1, allContracts: true }, true);
    tick(7);
    expect(orders()).toHaveLength(2);
    await settle(2, -1);
    tick(7, other);
    expect(orders()).toHaveLength(2);
    await settle(1, 0.95);
    expect(session.getSnapshot().activeMarket).toBe(other);
    session.stop();
});

test('Alternating rejects a single selected market', () => {
    expect(() => start({ symbols: [first], rotateAfterLosses: 0 })).toThrow(/at least two/);
});

test('continuous mode ignores nonmatching digits and only sends once per settled entry', async () => {
    const { tick, orders, settle, session } = start({ skipStreak: true, rotateAfterLosses: 0 }, true);
    tick(2);
    tick(4);
    expect(orders()).toHaveLength(1);
    expect(orders()[0].parameters.contract_type).toBe('DIGITODD');
    await settle(1, -1);
    tick(6, other);
    expect(orders()[1].parameters.underlying_symbol).toBe(other);
    expect(orders()[1].price).toBe(2.1);
    session.stop();
});

test('random mode draws at start and only switches when the loss rule is met', async () => {
    const { tick, orders, settle, session } = start({
        skipStreak: true, randomMarkets: true, rotateAfterLosses: 1, bothParities: true,
    }, true);
    const initial = session.getSnapshot().activeMarket;
    const next = initial === first ? other : first;
    tick(4, initial);
    await settle(1, 0.9);
    expect(session.getSnapshot().activeMarket).toBe(initial);
    tick(4, initial);
    expect(orders().map(order => order.parameters.contract_type)).toEqual(['DIGITEVEN', 'DIGITODD']);
    await settle(2, -1);
    expect(session.getSnapshot().activeMarket).toBe(next);
    session.stop();
});

test('fast rotation sends on another market without a purchase reply and respects stop', () => {
    const { tick, orders, session } = start({ fastExecution: true, rotateAfterLosses: 0, multiplier: 1, skipStreak: true });
    tick(1);
    tick(3, other);
    tick(5);
    expect(orders().map(order => order.parameters.underlying_symbol)).toEqual([first, other, first]);
    expect(session.getSnapshot().openOrders).toBe(3);
    session.stop();
    tick(1, other);
    expect(orders()).toHaveLength(3);
});

test('fast rotation reserves every unresolved stake against stop loss', () => {
    const { tick, orders, session } = start({ fastExecution: true, rotateAfterLosses: 0, multiplier: 1, skipStreak: true, stopLoss: 2 });
    tick(1);
    tick(3, other);
    tick(5);
    expect(orders()).toHaveLength(2);
    expect(session.getSnapshot().outstandingStake).toBe(2);
    session.stop();
});

test('fast loss rotation respects submission order and ignores previous turn results', async () => {
    const { tick, orders, session, settle } = start({ fastExecution: true, rotateAfterLosses: 1, streakLength: 1 }, true);
    tick(1);
    tick(3);
    tick(5);
    expect(orders()).toHaveLength(3);
    await settle(2, -1);
    expect(session.getSnapshot().activeMarket).toBe(first);
    await settle(1, 0.9);
    expect(session.getSnapshot().activeMarket).toBe(other);
    tick(1, other);
    expect(orders()).toHaveLength(3);
    // The last order on the previous market has no live result yet.
    tick(2, first);
    tick(3, other);
    expect(orders()[3].price).toBe(4.41);
    expect(orders()[3].parameters.underlying_symbol).toBe(other);
    await settle(4, -1);
    expect(session.getSnapshot().activeMarket).toBe(first);
    await settle(3, -1);
    expect(session.getSnapshot().activeMarket).toBe(first);
    session.stop();
});

test('a rejected fast order does not count as a loss', async () => {
    const { tick, session } = start({ fastExecution: true, rotateAfterLosses: 1, skipStreak: true });
    mockSend.mockResolvedValueOnce({ error: { message: 'Rejected' } });
    tick(1);
    await jest.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot().openOrders).toBe(0);
    expect(session.getSnapshot().activeMarket).toBe(first);
    session.stop();
});

test('fast Martingale waits for the correct market digit, compounds losses and resets without buy replies', () => {
    const { tick, orders, session } = start({ fastExecution: true, rotateAfterLosses: 0, skipStreak: true });
    tick(1);
    tick(9, other);
    expect(orders()).toHaveLength(1);
    tick(2);
    tick(7, other);
    tick(4, other);
    tick(3);
    tick(5);
    tick(1, other);
    expect(orders().map(order => order.price)).toEqual([1, 2.1, 4.41, 1]);
    expect(session.getSnapshot().outstandingStake).toBe(8.51);
    session.stop();
});

test('fast Martingale permits overlap below the threshold, then applies a late correction once', async () => {
    const { tick, orders, session, settle } = start({
        fastExecution: true, rotateAfterLosses: 0, skipStreak: true, after: 2, stake: 0.5,
    }, true);
    tick(1);
    tick(1, other);
    tick(2);
    expect(orders().map(order => order.price)).toEqual([0.5, 0.5]);
    tick(4, other);
    tick(2);
    expect(orders()[2].price).toBe(1.05);
    await settle(2, -0.5);
    await settle(1, 0.48);
    tick(2);
    tick(3, other);
    expect(orders()[3].price).toBe(1.05);
    expect(session.getSnapshot().losses).toBe(1);
    session.stop();
});

test('fast same-tick contracts share one pre-entry stake and cannot exceed reserved funds', () => {
    const { tick, orders, session } = start({
        fastExecution: true, rotateAfterLosses: 0, allContracts: true, streakLength: 1, stopLoss: 2,
    });
    tick(7);
    expect(orders().map(order => order.price)).toEqual([1, 1]);
    expect(session.getSnapshot().outstandingStake).toBe(2);
    session.stop();
});
