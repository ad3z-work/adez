import { Subject } from 'rxjs';
import { DigitEntrySession, type DigitEntrySettings } from '../digit-entry.service';
import type { DigitContract } from '../digit-entry-rules';

type Request = {
    buy?: string;
    price?: number;
    proposal_open_contract?: number;
    parameters?: { contract_type: DigitContract; underlying_symbol: string };
};
type Reply = { buy?: { contract_id: number; buy_price: number; payout?: number | string }; error?: { code: string } };
const mockSend = jest.fn<Promise<object>, [Request]>();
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
const flush = () => jest.advanceTimersByTimeAsync(0);

function start(overrides: Partial<DigitEntrySettings> = {}) {
    mockAccount = expect.getState().currentTestName;
    const buys: { request: Request; resolve: (reply: Reply) => void }[] = [];
    mockSend.mockImplementation(request => {
        if (!request.buy) return Promise.resolve({ subscription: { id: 'settlements' } });
        return new Promise(resolve => buys.push({ request, resolve }));
    });
    const feed = { send: jest.fn(), close: jest.fn(), onmessage: jest.fn<void, [{ data: string }]>() };
    const socket = jest.spyOn(globalThis, 'WebSocket').mockImplementation(() => feed as unknown as WebSocket);
    Object.defineProperty(socket, 'OPEN', { value: 1, configurable: true });
    const session = new DigitEntrySession(() => undefined);
    const settings = {
        symbols: [first, other],
        contract: 'DIGITEVEN' as DigitContract,
        entry: 4,
        stake: 1,
        multiplier: 2.1,
        after: 1,
        stopLoss: 100,
        takeProfit: 100,
        ...overrides,
    };
    session.start(settings, mockAccount, 'USD');
    const emit = (message: object) => feed.onmessage({ data: JSON.stringify(message) });
    emit({ msg_type: 'active_symbols', active_symbols: settings.symbols.map(symbol => ({ symbol })) });
    const epochs = new Map<string, number>();
    const tick = (digit: number, symbol = first, options: { epoch?: number; precision?: number } = {}) => {
        const epoch = options.epoch ?? (epochs.get(symbol) ?? 100) + 1;
        epochs.set(symbol, epoch);
        const precision = options.precision ?? 0;
        emit({
            msg_type: 'tick',
            tick: { symbol, pip_size: precision, quote: 1000 + digit / 10 ** precision, epoch },
        });
    };
    const signal = (previous = 2, precision = 0) => {
        tick(previous, first, { precision });
        tick(settings.entry, first, { precision });
    };
    const confirm = async (index: number, payout?: number | string) => {
        buys[index].resolve({ buy: { contract_id: index + 1, buy_price: buys[index].request.price, payout } });
        await flush();
    };
    const settle = async (index: number, profit: number) => {
        await confirm(index);
        mockMessages.next({
            data: {
                subscription: { id: 'settlements' },
                proposal_open_contract: { contract_id: index + 1, profit, is_sold: 1 },
            },
        });
        await flush();
    };
    return {
        session,
        tick,
        signal,
        emit,
        buys,
        settle,
        confirm,
        settings,
        prices: () => buys.map(buy => buy.request.price),
    };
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

test.each([
    { selection: 'one market', symbols: [first] },
    { selection: 'multiple markets', symbols: [first, other] },
])('fast execution defaults on for $selection and continues after purchase timeouts', async ({ symbols }) => {
    const { session, tick, buys } = start({ symbols });
    for (let index = 0; index < 16; index++) {
        await jest.advanceTimersByTimeAsync(1000);
        tick(4);
        if (symbols.length > 1) tick(4, other);
    }
    expect(buys).toHaveLength(15);
    expect(buys.every(buy => buy.request.parameters.underlying_symbol === first)).toBe(true);
    expect(session.getSnapshot().history.some(trade => trade.status === 'unconfirmed')).toBe(true);
    expect(session.getSnapshot().blockedEntries.unconfirmedOrder).toBe(0);
    expect(mockSend.mock.calls.filter(([request]) => request.proposal_open_contract)).toHaveLength(1);
    if (symbols.length > 1) expect(session.getSnapshot().blockedEntries.activeOrder).toBeGreaterThan(0);
});

test('explicitly disabled fast execution still serializes purchases', () => {
    const { tick, buys, session } = start({ fastExecution: false });
    for (const digit of [2, 4, 4, 4]) tick(digit);
    expect(buys).toHaveLength(1);
    expect(session.getSnapshot().blockedEntries.activeOrder).toBe(2);
});

test.each([
    { contract: 'DIGITEVEN', entry: 4, previous: 2, loss: 1, win: 6 },
    { contract: 'DIGITODD', entry: 3, previous: 1, loss: 2, win: 7 },
    { contract: 'DIGITOVER', entry: 6, previous: 5, loss: 2, win: 8 },
    { contract: 'DIGITUNDER', entry: 3, previous: 2, loss: 6, win: 1 },
] as const)('$contract sizes immediately from live outcomes with martingale-after and win reset', scenario => {
    const { tick, signal, prices } = start({ contract: scenario.contract, entry: scenario.entry, after: 2 });
    for (let index = 0; index < 3; index++) {
        signal(scenario.previous);
        tick(scenario.loss);
    }
    signal(scenario.previous);
    tick(scenario.win);
    signal(scenario.previous);
    expect(prices()).toEqual([1, 1, 2.1, 4.41, 1]);
});

test('late out-of-order settlements retain purchase order when correcting the loss streak', async () => {
    const { signal, tick, settle, prices } = start();
    signal();
    tick(1);
    signal();
    tick(1);
    await settle(1, -2.1);
    await settle(0, 0.9);
    signal();
    expect(prices()).toEqual([1, 2.1, 2.1]);
});

test('a late rejection removes its provisional loss without erasing a later loss', async () => {
    const { signal, tick, buys, prices } = start();
    signal();
    tick(1);
    signal();
    tick(1);
    buys[0].resolve({ error: { code: 'PriceMoved' } });
    await flush();
    await jest.advanceTimersByTimeAsync(5000);
    signal();
    expect(prices()).toEqual([1, 2.1, 2.1]);
});

test('duplicate timestamps neither purchase twice nor overwrite the next outcome', () => {
    const { signal, tick, prices } = start();
    signal();
    tick(4, first, { epoch: 102 });
    expect(prices()).toEqual([1]);
    tick(1);
    signal();
    expect(prices()).toEqual([1, 2.1]);
});

test.each(['gap', 'missing epoch', 'precision change'] as const)(
    '%s makes the next outcome unknown until an official result arrives',
    async interruption => {
        const { signal, tick, emit, settle, prices, session } = start();
        signal();
        const precision = interruption === 'precision change' ? 1 : 0;
        if (interruption === 'missing epoch') {
            emit({ msg_type: 'tick', tick: { symbol: first, quote: 1002, pip_size: 0 } });
        } else {
            tick(2, first, { epoch: interruption === 'gap' ? 105 : 103, precision });
        }
        signal(2, precision);
        expect(prices()).toEqual([1]);
        expect(session.getSnapshot().blockedEntries.unconfirmedOrder).toBeGreaterThan(0);
        await settle(0, -1);
        signal(2, precision);
        expect(prices()).toEqual([1, 2.1]);
    }
);

test('a stake that exceeds the unreserved budget is blocked instead of being reduced', () => {
    const { signal, tick, prices, session } = start({ stopLoss: 3 });
    signal();
    tick(1);
    signal();
    expect(prices()).toEqual([1]);
    expect(session.getSnapshot()).toMatchObject({ running: true, blockedEntries: { riskLimit: 1 } });
});

test('insufficient budget stops the session when no unresolved exposure can free funds', async () => {
    const { signal, tick, settle, prices, session } = start({ stopLoss: 3 });
    signal();
    tick(1);
    await settle(0, -1);
    signal();
    expect(prices()).toEqual([1]);
    expect(session.getSnapshot().running).toBe(false);
});

test('martingale overflow stops new orders rather than staking the entire remaining budget', () => {
    const { signal, tick, prices, session } = start({ multiplier: Number.MAX_VALUE });
    signal();
    tick(1);
    signal();
    expect(prices()).toEqual([1]);
    expect(session.getSnapshot().stopping).toBe(true);
});

test('trimming visible history preserves all reserved stakes and the ordered martingale ledger', async () => {
    const { tick, signal, settle, prices, session } = start({ stopLoss: 121 });
    for (let index = 0; index < 121; index++) {
        await jest.advanceTimersByTimeAsync(1000);
        tick(4);
    }
    expect(prices()).toHaveLength(120);
    expect(session.getSnapshot().history).toHaveLength(100);
    tick(1);
    signal();
    expect(prices()).toHaveLength(120);
    expect(session.getSnapshot().blockedEntries.riskLimit).toBe(1);
    await settle(0, 0.9);
    signal();
    expect(prices()).toHaveLength(121);
    expect(prices()[120]).toBe(2.1);
});

test('Stop blocks orders synchronously and keeps reconciling a late purchase after timeout', async () => {
    const { session, tick, buys, settle, settings } = start({ consecutive: true, streakLength: 1 });
    tick(2);
    session.stop();
    session.stop();
    expect(session.getSnapshot()).toMatchObject({ running: false, stopping: true, openOrders: 1, outstandingStake: 1 });
    expect(() => session.start(settings, mockAccount, 'USD')).toThrow(/still being reconciled/);
    tick(4);
    expect(buys).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(13000);
    expect(session.getSnapshot()).toMatchObject({ running: false, stopping: true, openOrders: 1 });
    await settle(0, 0.9);
    await jest.advanceTimersByTimeAsync(5000);
    expect(session.getSnapshot()).toMatchObject({
        running: false,
        stopping: false,
        openOrders: 0,
        profit: 0.9,
        trades: 1,
    });
    expect(() => session.start(settings, mockAccount, 'USD')).not.toThrow();
    expect(session.getSnapshot().running).toBe(true);
    session.stop();
});

test('a live loss reaches stop loss before the purchase reply arrives', () => {
    const { session, tick, buys } = start({ consecutive: true, streakLength: 1, stopLoss: 1 });
    tick(2);
    tick(1);
    expect(session.getSnapshot()).toMatchObject({
        running: false,
        stopping: true,
        profit: 0,
        liveProfit: -1,
        riskFloor: -1,
    });
    expect(session.getSnapshot().status).toContain('Live loss estimate');
    tick(4);
    expect(buys).toHaveLength(1);
});

test('the live take-profit check runs before the next eligible order and settlement corrects without restarting', async () => {
    const { session, tick, buys, confirm, settle } = start({ consecutive: true, streakLength: 1, takeProfit: 0.9 });
    tick(2);
    await confirm(0, '1.90');
    tick(4);
    expect(buys).toHaveLength(1);
    expect(session.getSnapshot()).toMatchObject({
        running: false,
        stopping: true,
        profit: 0,
        liveProfit: 0.9,
        unpricedOrders: 0,
    });
    await settle(0, -1);
    expect(session.getSnapshot()).toMatchObject({
        running: false,
        stopping: false,
        profit: -1,
        liveProfit: -1,
        openOrders: 0,
    });
    tick(6);
    expect(buys).toHaveLength(1);
});

test('unknown winning payouts are never invented to claim take profit', () => {
    const { session, tick, buys } = start({ consecutive: true, streakLength: 1, takeProfit: 0.1 });
    tick(2);
    tick(4);
    expect(buys).toHaveLength(2);
    expect(session.getSnapshot()).toMatchObject({
        running: true,
        profit: 0,
        liveProfit: 0,
        unpricedOrders: 2,
        riskFloor: -2,
    });
});

test('a delayed payout prices the existing live win and stops without waiting for settlement', async () => {
    const { session, tick, buys, confirm } = start({
        consecutive: true,
        streakLength: 1,
        reverseStreak: true,
        takeProfit: 0.9,
    });
    tick(1);
    tick(2);
    expect(session.getSnapshot()).toMatchObject({ running: true, liveProfit: 0, unpricedOrders: 1 });
    await confirm(0, 1.9);
    expect(session.getSnapshot()).toMatchObject({ running: false, stopping: true, profit: 0, liveProfit: 0.9 });
    expect(buys).toHaveLength(1);
});

test('duplicate settlement events cannot count profit twice', async () => {
    const { signal, settle, session } = start();
    signal();
    await settle(0, 0.9);
    await settle(0, 0.9);
    expect(session.getSnapshot()).toMatchObject({ trades: 1, profit: 0.9, wins: 1, openOrders: 0 });
});

test('a cached official loss takes priority over a provisional win when the purchase reply arrives', async () => {
    const { session, tick, confirm } = start({
        consecutive: true,
        streakLength: 1,
        reverseStreak: true,
        takeProfit: 0.9,
    });
    tick(1);
    tick(2);
    await flush();
    mockMessages.next({
        data: {
            subscription: { id: 'settlements' },
            proposal_open_contract: { contract_id: 1, is_sold: 1, profit: -1 },
        },
    });
    await confirm(0, 1.9);
    expect(session.getSnapshot()).toMatchObject({
        running: true,
        stopping: false,
        liveProfit: -1,
        profit: -1,
        trades: 1,
    });
});

test('an open-contract payout can price a live win without waiting for final settlement', async () => {
    const { session, tick, confirm } = start({
        consecutive: true,
        streakLength: 1,
        reverseStreak: true,
        takeProfit: 0.9,
    });
    tick(1);
    await confirm(0);
    tick(2);
    mockMessages.next({
        data: {
            subscription: { id: 'settlements' },
            proposal_open_contract: { contract_id: 1, is_sold: 0, profit: 0, payout: '1.90' },
        },
    });
    await flush();
    expect(session.getSnapshot()).toMatchObject({
        running: false,
        stopping: true,
        liveProfit: 0.9,
        profit: 0,
        trades: 0,
    });
});

const alternating = { consecutive: true, skipStreak: true, rotateAfterLosses: 0, fastExecution: true };

test.each([true, false])('Alternating Stop locks both markets before a late buy reply, fast=%s', async fastExecution => {
    const { session, tick, buys, settle } = start({ ...alternating, fastExecution });
    tick(2);
    session.stop();
    session.stop();
    expect(session.getSnapshot()).toMatchObject({ running: false, stopping: true });
    tick(4, other);
    await settle(0, -1);
    tick(2);
    tick(4, other);
    expect(buys).toHaveLength(1);
    expect(session.getSnapshot()).toMatchObject({ running: false, stopping: false, profit: -1, trades: 1 });
});

test.each([true, false])('Alternating enforces confirmed take profit and never resumes, fast=%s', async fastExecution => {
    const { session, tick, buys, settle } = start({ ...alternating, fastExecution, takeProfit: 0.9 });
    tick(2);
    await settle(0, 0.9);
    tick(4, other);
    expect(buys).toHaveLength(1);
    expect(session.getSnapshot()).toMatchObject({ running: false, profit: 0.9 });
});

test.each([true, false])('Alternating respects exact stop loss with the next market ready, fast=%s', async fastExecution => {
    const { session, tick, buys, settle } = start({ ...alternating, fastExecution, stopLoss: 1 });
    tick(2);
    tick(1);
    tick(2, other);
    expect(session.getSnapshot().running).toBe(!fastExecution);
    await settle(0, -1);
    expect(buys).toHaveLength(1);
    expect(session.getSnapshot()).toMatchObject({ running: false, profit: -1 });
});

test('Alternating blocks the next market as soon as the winning payout reaches take profit', async () => {
    const { session, tick, buys, confirm, settle } = start({ ...alternating, takeProfit: 0.9 });
    tick(2);
    tick(4);
    await confirm(0, '1.90');
    tick(6, other);
    expect(buys).toHaveLength(1);
    expect(session.getSnapshot()).toMatchObject({ running: false, liveProfit: 0.9 });
    await settle(0, 0.9);
    expect(session.getSnapshot().profit).toBe(0.9);
});

test('Alternating pauses at a priced target while a second order is unresolved', async () => {
    const { session, tick, buys, confirm, settle } = start({ ...alternating, multiplier: 1, takeProfit: 0.9 });
    tick(2);
    await confirm(0, '1.90');
    tick(2, other);
    tick(4);
    expect(buys).toHaveLength(2);
    await settle(0, 0.9);
    expect(session.getSnapshot().running).toBe(false);
    await settle(1, -1);
    expect(session.getSnapshot()).toMatchObject({ running: false, profit: -0.1, openOrders: 0 });
});
