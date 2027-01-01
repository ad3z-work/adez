import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$, isAuthorized$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { getRotationOrder } from '@/external/bot-skeleton/services/tradeEngine/utils/market-rotation';
import { trackStepTicks } from '../hedging-tick-analysis';
import { StepFlowSession, type StepFlowSettings } from '../step-flow.service';

jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({
    api_base: {
        api: { connection: { readyState: 1 }, send: jest.fn(), onMessage: jest.fn() },
        is_running: false,
        isCurrentSocketAuthorized: true,
    },
}));
jest.mock('@/components/shared/utils/currency/currency', () => ({ getDecimalPlaces: () => 2 }));
jest.mock('../hedging-tick-analysis', () => ({ trackStepTicks: jest.fn() }));

const authorize = (loginid: string) => authData$.next({ loginid, currency: 'USD', balance: 100, is_virtual: 1 });
const send = jest.fn();
const clock = jest.fn();
const messages = api_base.api.onMessage as jest.Mock;
const track = trackStepTicks as jest.Mock;
const settings: StepFlowSettings = {
    symbol: 'stpRNG',
    stake: 1,
    takeProfit: 2,
    stopLoss: 3,
    fast: true,
    maxOpen: 3,
};
const account = 'VRTC1';
const startTime = 1_800_000_000;
const prices = (end: number, sign = 1) =>
    Array.from({ length: 24 }, (_, i) => ({
        epoch: end - 23 + i,
        quote: 100 + ((end - 23 + i - startTime) * sign) / 10,
    }));
const proposal = (id = 'q', payout = 1.95) => ({ proposal: { id, ask_price: '1.00', payout } });
const sold = (id: number, profit: number) => ({
    proposal_open_contract: { contract_id: id, is_sold: 1, profit, entry_tick: '102.0', exit_tick: '102.1' },
});
const flush = async () => {
    await jest.advanceTimersByTimeAsync(0);
};
const lastFeed = () => track.mock.calls[track.mock.calls.length - 1];
const emit = (epoch: number, sign = 1) => {
    jest.setSystemTime(epoch * 1000);
    lastFeed()[1](prices(epoch, sign));
};
const orders = () => send.mock.calls.filter(([request]) => request.buy).map(([request]) => request);
const pending = () => {
    let resolve: (value: unknown) => void;
    const promise = new Promise(done => {
        resolve = done;
    });
    return { promise, resolve };
};
let session: StepFlowSession;
let cleanup: () => void;

beforeEach(async () => {
    jest.useFakeTimers({ now: startTime * 1000 });
    authorize(account);
    isAuthorized$.next(true);
    Object.assign(api_base, { isCurrentSocketAuthorized: true });
    clock.mockReset().mockResolvedValue({ time: startTime });
    messages.mockReset().mockReturnValue({ subscribe: () => ({ unsubscribe: jest.fn() }) });
    (api_base.api.send as jest.Mock).mockImplementation(request => (request.time ? clock() : send(request)));
    track.mockReset().mockReturnValue(jest.fn());
    send.mockReset();
    session = new StepFlowSession();
    cleanup = session.watch(settings.symbol);
    await flush();
    emit(startTime);
});

afterEach(() => {
    session.stop();
    cleanup();
    jest.useRealTimers();
    expect(getRotationOrder(account)).toBeUndefined();
});

it('sends a second buy before confirmation and reserves every stake against stop loss', async () => {
    const first = pending();
    const second = pending();
    const buys = [first, second];
    send.mockImplementation(request =>
        request.proposal
            ? Promise.resolve(proposal('q' + buys.length))
            : request.buy
              ? buys.shift().promise
              : Promise.resolve(sold(request.contract_id, -1))
    );
    session.start({ ...settings, stopLoss: 2 }, account, 'USD');
    expect(send).not.toHaveBeenCalled();
    for (let delta = 1; delta <= 3; delta++) {
        emit(startTime + delta);
        await flush();
    }
    expect(orders()).toEqual([
        { buy: 'q2', price: 1 },
        { buy: 'q1', price: 1 },
    ]);
    expect(session.getSnapshot()).toMatchObject({ open: 2, exposure: 2, running: true });
    second.resolve({ buy: { contract_id: 102 } });
    first.resolve({ buy: { contract_id: 101 } });
    await jest.advanceTimersByTimeAsync(2600);
    expect(session.getSnapshot()).toMatchObject({
        profit: -2,
        losses: 2,
        open: 0,
        exposure: 0,
        running: false,
        locked: false,
        status: 'Stop loss reached.',
        trades: [
            { contractId: 102, status: 'Lost' },
            { contractId: 101, status: 'Lost' },
        ],
    });
});

it('blocks a second order in sequential mode and reconciles a stopped trade on the original account only', async () => {
    send.mockResolvedValueOnce(proposal())
        .mockResolvedValueOnce({ buy: { contract_id: 55 } })
        .mockResolvedValue(sold(55, 0.95));
    session.start({ ...settings, fast: false }, account, 'USD');
    emit(startTime + 1, -1);
    await flush();
    expect(send.mock.calls[0][0]).toMatchObject({ contract_type: 'PUT', duration: 1, duration_unit: 't' });
    emit(startTime + 2, -1);
    await flush();
    expect(orders()).toHaveLength(1);
    session.stop();
    session.clear();
    expect(session.getSnapshot()).toMatchObject({ running: false, locked: true, open: 1, exposure: 1 });
    expect(() => session.start(settings, account, 'USD')).toThrow();
    authorize('OTHER');
    await jest.advanceTimersByTimeAsync(2600);
    expect(send).toHaveBeenCalledTimes(2);
    authorize(account);
    await jest.advanceTimersByTimeAsync(2050);
    expect(session.getSnapshot()).toMatchObject({
        running: false,
        locked: false,
        open: 0,
        exposure: 0,
        profit: 0.95,
        wins: 1,
        trades: [{ direction: 'Fall', status: 'Won', contractId: 55, entry: 102, exit: 102.1 }],
    });
    session.clear();
    expect(session.getSnapshot()).toMatchObject({ trades: [], profit: 0, wins: 0 });
});

it('does not execute an old proposal after Stop, including if the user restarts', async () => {
    const quote = pending();
    send.mockReturnValueOnce(quote.promise);
    session.start(settings, account, 'USD');
    emit(startTime + 1);
    session.stop();
    session.start(settings, account, 'USD');
    quote.resolve(proposal());
    await flush();
    expect(orders()).toHaveLength(0);
    expect(session.getSnapshot().running).toBe(true);
});

it('skips duplicates, stale ticks, gaps, late quotes, low payouts and first history after reconnect', async () => {
    const late = pending();
    send.mockReturnValueOnce(late.promise).mockResolvedValueOnce(proposal('cheap', 1.35));
    session.start(settings, account, 'USD');
    emit(startTime + 1);
    emit(startTime + 1);
    emit(startTime + 2);
    late.resolve(proposal('stale'));
    await flush();
    expect(session.getSnapshot().quotes.CALL?.payout).toBe(1.35);
    const gap = prices(startTime + 3);
    gap[21].epoch--;
    lastFeed()[1](gap);
    jest.setSystemTime((startTime + 30) * 1000);
    lastFeed()[1](prices(startTime + 4));
    expect(session.getSnapshot().feed).toBe('stale');
    const old = lastFeed();
    old[2]();
    await jest.advanceTimersByTimeAsync(2000);
    expect(track).toHaveBeenCalledTimes(2);
    emit(startTime + 32);
    old[1](prices(startTime + 33));
    expect(send).toHaveBeenCalledTimes(2);
    expect(orders()).toHaveLength(0);
});

it('halts immediately at confirmed take profit, even while another quote is pending', async () => {
    const quote = pending();
    send.mockResolvedValueOnce(proposal())
        .mockResolvedValueOnce({ buy: { contract_id: 86 } })
        .mockReturnValueOnce(quote.promise)
        .mockResolvedValue(sold(86, 0.95));
    session.start({ ...settings, takeProfit: 0.95 }, account, 'USD');
    emit(startTime + 1);
    await jest.advanceTimersByTimeAsync(2000);
    emit(startTime + 3);
    await jest.advanceTimersByTimeAsync(501);
    quote.resolve(proposal('after-profit'));
    await flush();
    expect(orders()).toHaveLength(1);
    expect(session.getSnapshot()).toMatchObject({ profit: 0.95, running: false, status: 'Take profit reached.' });
});

it('retains an uncertain buy until a late confirmation and ignores unrelated settlement results', async () => {
    const buy = pending();
    send.mockResolvedValueOnce(proposal())
        .mockReturnValueOnce(buy.promise)
        .mockResolvedValueOnce(sold(777, 5))
        .mockResolvedValueOnce(sold(88, 0));
    session.start(settings, account, 'USD');
    emit(startTime + 1);
    await jest.advanceTimersByTimeAsync(8001);
    expect(session.getSnapshot()).toMatchObject({
        running: false,
        locked: true,
        exposure: 1,
        trades: [{ status: 'Unknown' }],
    });
    buy.resolve({ buy: { contract_id: 88 } });
    await jest.advanceTimersByTimeAsync(2501);
    expect(session.getSnapshot()).toMatchObject({ locked: true, open: 1, profit: 0 });
    await jest.advanceTimersByTimeAsync(2000);
    expect(session.getSnapshot()).toMatchObject({
        locked: false,
        open: 0,
        profit: 0,
        trades: [{ status: 'Refunded' }],
    });
    expect(orders()).toHaveLength(1);
});

it('releases the stake only on an explicit broker rejection', async () => {
    send.mockResolvedValueOnce(proposal()).mockRejectedValueOnce({
        error: { code: 'InsufficientBalance', message: 'Insufficient balance.' },
    });
    session.start(settings, account, 'USD');
    emit(startTime + 1);
    await flush();
    expect(session.getSnapshot()).toMatchObject({
        running: false,
        locked: false,
        exposure: 0,
        status: 'Insufficient balance.',
        trades: [{ status: 'Rejected' }],
    });
});

it('rejects unsupported markets, excessive concurrency, imprecise stakes and insufficient loss limits', () => {
    for (const invalid of [
        { symbol: 'R_100' },
        { stake: 0.001 },
        { maxOpen: 4 },
        { stopLoss: 0.5 },
        { takeProfit: NaN },
    ]) {
        expect(() => session.start({ ...settings, ...invalid }, account, 'USD')).toThrow();
    }
    expect(send).not.toHaveBeenCalled();
});

it('retains original settings across tab changes and requires an explicit restart after logout', async () => {
    const original = { ...settings };
    session.start(original, account, 'USD');
    original.stake = 99;
    cleanup();
    cleanup = session.watch('stpRNG3');
    expect(session.getSnapshot()).toMatchObject({ running: true, symbol: settings.symbol, currency: 'USD', settings });
    expect(track).toHaveBeenCalledTimes(1);
    isAuthorized$.next(false);
    authData$.next(null);
    authorize(account);
    isAuthorized$.next(true);
    emit(startTime + 1);
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(session.getSnapshot()).toMatchObject({ running: false, locked: false });
});

it('invalidates a pending quote on an account change even if the original account comes back', async () => {
    const quote = pending();
    send.mockReturnValueOnce(quote.promise);
    session.start(settings, account, 'USD');
    emit(startTime + 1);
    authorize('OTHER');
    authorize(account);
    quote.resolve(proposal());
    await flush();
    expect(orders()).toHaveLength(0);
    expect(session.getSnapshot().running).toBe(false);
});

it('pauses on an unverified replacement socket and never buys against an older proposal tick', async () => {
    session.start(settings, account, 'USD');
    Object.assign(api_base, { isCurrentSocketAuthorized: false });
    emit(startTime + 1);
    expect(send).not.toHaveBeenCalled();
    Object.assign(api_base, { isCurrentSocketAuthorized: true });
    send.mockResolvedValueOnce({ proposal: { ...proposal().proposal, spot_time: startTime } });
    emit(startTime + 2);
    await flush();
    expect(orders()).toHaveLength(0);
    expect(session.getSnapshot().status).toContain('different tick');
});

it('uses a low-latency server time reading for a skewed local clock and still rejects delayed data', async () => {
    cleanup();
    clock.mockResolvedValueOnce({ time: startTime + 120 });
    session = new StepFlowSession();
    cleanup = session.watch(settings.symbol);
    await flush();
    lastFeed()[1](prices(startTime + 110));
    session.start(settings, account, 'USD');
    lastFeed()[1](prices(startTime + 111));
    expect(session.getSnapshot().feed).toBe('stale');
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(proposal('below-price-limit', 1.2));
    lastFeed()[1](prices(startTime + 120));
    await flush();
    expect(session.getSnapshot().feed).toBe('live');
    expect(send).toHaveBeenCalledTimes(1);
});

it('settles from the shared account stream exactly once without cancelling the shared subscription', async () => {
    const unsubscribe = jest.fn();
    const subscribe = jest.fn().mockReturnValue({ unsubscribe });
    messages.mockReturnValue({ subscribe });
    send.mockResolvedValueOnce(proposal()).mockResolvedValueOnce({ buy: { contract_id: 92 } });
    session.start(settings, account, 'USD');
    emit(startTime + 1);
    await flush();
    const consume = subscribe.mock.calls[0][0];
    consume({ data: sold(77, -1) });
    expect(session.getSnapshot().open).toBe(1);
    consume({ data: sold(92, 0.95) });
    consume({ data: sold(92, 0.95) });
    await jest.advanceTimersByTimeAsync(3000);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(session.getSnapshot()).toMatchObject({ open: 0, profit: 0.95, wins: 1 });
});

describe('one-tick Martingale and live limits', () => {
    const priced = (stake: number) => ({
        proposal: { id: 'stake-' + stake, ask_price: stake, payout: Math.round(stake * 195) / 100 },
    });

    // A move of +1 follows the initial trend, -1 reverses it. Every buy stays
    // unacknowledged until the test explicitly releases its own broker reply.
    function replay(sign = 1, stopLoss = 50, overrides: Partial<StepFlowSettings> = {}) {
        const tape = prices(startTime);
        const buys: ReturnType<typeof pending>[] = [];
        const subscribe = jest.fn().mockReturnValue({ unsubscribe: jest.fn() });
        messages.mockReturnValue({ subscribe });
        send.mockImplementation(request => {
            if (request.proposal) return Promise.resolve(priced(request.amount));
            if (!request.buy) throw new Error('Unexpected broker request');
            const buy = pending();
            buys.push(buy);
            return buy.promise;
        });
        function tick(move: number) {
            const previous = tape[tape.length - 1];
            const epoch = previous.epoch + 1;
            tape.push({ epoch, quote: (Math.round(previous.quote * 10) + sign * move) / 10 });
            jest.setSystemTime(epoch * 1000);
            lastFeed()[1](tape.slice());
        }
        if (sign < 0) for (let i = 0; i < 12; i++) tick(1);
        const baseline = tape.length - 1;
        session.start({ ...settings, multiplier: 2.1, stopLoss, takeProfit: 50, ...overrides }, account, 'USD');

        return {
            async moves(...changes: number[]) {
                for (const change of changes) {
                    tick(change);
                    await flush();
                }
            },
            async settle(order: number, entryOffset: number, profit: number) {
                const id = 100 + order;
                buys[order - 1].resolve({ buy: { contract_id: id } });
                await flush();
                const entry = tape[baseline + entryOffset];
                const exit = tape[baseline + entryOffset + 1];
                const contract = {
                    contract_id: id,
                    is_sold: 1,
                    profit,
                    entry_tick: entry.quote,
                    entry_tick_time: entry.epoch,
                    exit_tick: exit.quote,
                    exit_tick_time: exit.epoch,
                };
                for (const [receive] of subscribe.mock.calls) receive({ data: { proposal_open_contract: contract } });
                await flush();
            },
        };
    }

    it('stops fixed-stake trading on the winning exit before quoting another eligible signal', async () => {
        const { moves, settle } = replay(1, 50, { multiplier: 1, takeProfit: 0.95 });
        await moves(1, 1);
        expect(session.getSnapshot()).toMatchObject({ running: true, open: 2, exposure: 2, liveProfit: 0 });
        await moves(1);
        expect(session.getSnapshot()).toMatchObject({
            running: false,
            locked: true,
            open: 2,
            exposure: 2,
            profit: 0,
            liveProfit: 0.95,
            status: expect.stringContaining('Take profit'),
        });
        expect(send.mock.calls.filter(([request]) => request.proposal)).toHaveLength(2);
        await moves(-1);
        await settle(1, 2, 0.95);
        await settle(2, 3, -1);
        expect(session.getSnapshot()).toMatchObject({
            running: false,
            locked: false,
            open: 0,
            exposure: 0,
            profit: -0.05,
            liveProfit: -0.05,
        });
        await moves(1, 1, 1, 1);
        expect(orders()).toHaveLength(2);
    });

    it('counts two outstanding fixed-stake losses once each at the order cap, even on neutral ticks', async () => {
        const { moves, settle } = replay(1, 2, { multiplier: 1, maxOpen: 2 });
        await moves(1, 1, -1);
        expect(session.getSnapshot()).toMatchObject({ liveProfit: -1, profit: 0, running: true, open: 2 });
        await moves(-1);
        expect(session.getSnapshot()).toMatchObject({
            liveProfit: -2,
            profit: 0,
            losses: 0,
            running: false,
            locked: true,
            exposure: 2,
            status: expect.stringContaining('Stop loss'),
        });
        await settle(2, 3, -1);
        expect(session.getSnapshot()).toMatchObject({ liveProfit: -2, profit: -1, losses: 1, exposure: 1 });
        await settle(1, 2, -1);
        expect(session.getSnapshot()).toMatchObject({ liveProfit: -2, profit: -2, losses: 2, locked: false });
        expect(orders()).toHaveLength(2);
    });

    it('uses the actual higher-stake net payout to stop at the combined live profit target', async () => {
        const { moves, settle } = replay(1, 50, { takeProfit: 1 });
        // 1.00 loss followed by a 4.10 gross payout on 2.10 leaves exactly 1.00 net.
        await moves(1, -1, -1, 1, 1, 1, 1);
        expect(session.getSnapshot()).toMatchObject({ running: true, liveProfit: -1, profit: 0, exposure: 3.1 });
        await moves(1);
        expect(session.getSnapshot()).toMatchObject({
            liveProfit: 1,
            profit: 0,
            open: 2,
            running: false,
            locked: true,
            status: expect.stringContaining('Take profit'),
        });
        expect(orders().map(order => order.price)).toEqual([1, 2.1]);
        await settle(1, 2, -1);
        expect(session.getSnapshot()).toMatchObject({ liveProfit: 1, profit: -1, exposure: 2.1, locked: true });
        await settle(2, 7, 2);
        expect(session.getSnapshot()).toMatchObject({ liveProfit: 1, profit: 1, wins: 1, losses: 1, locked: false });
    });

    it('latches a live Fall stop loss even if Deriv later confirms a shifted winning fill', async () => {
        const { moves, settle } = replay(-1, 1);
        await moves(1, -1, -1);
        expect(session.getSnapshot()).toMatchObject({
            running: false,
            locked: true,
            exposure: 1,
            profit: 0,
            liveProfit: -1,
            status: expect.stringContaining('Stop loss'),
        });
        await moves(1);
        await settle(1, 3, 0.95);
        await moves(1, 1, 1);
        expect(session.getSnapshot()).toMatchObject({
            running: false,
            locked: false,
            exposure: 0,
            liveProfit: 0.95,
            profit: 0.95,
            wins: 1,
            losses: 0,
        });
        expect(orders()).toHaveLength(1);
    });

    it('manual Stop blocks an in-flight quote immediately and keeps an unacknowledged buy reserved', async () => {
        const { moves, settle } = replay(1, 50, { multiplier: 1 });
        await moves(1);
        const quote = pending();
        send.mockReturnValueOnce(quote.promise);
        await moves(1);
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ proposal: 1 }));
        session.stop();
        session.stop();
        expect(session.getSnapshot()).toMatchObject({ running: false, locked: true, open: 1, exposure: 1 });
        expect(() => session.start(settings, account, 'USD')).toThrow();
        quote.resolve(priced(1));
        await flush();
        await moves(1, 1, 1);
        await settle(1, 2, 0.95);
        expect(orders()).toHaveLength(1);
        expect(session.getSnapshot()).toMatchObject({
            running: false,
            locked: false,
            open: 0,
            exposure: 0,
            liveProfit: 0.95,
            profit: 0.95,
        });
    });

    it.each([1, -1])('sizes from live entry and exit ticks before any buy reply (trend %i)', async sign => {
        const { moves, settle } = replay(sign);
        await moves(1, -1);
        expect(session.getSnapshot()).toMatchObject({ waitingForOutcome: true, open: 1 });
        expect(session.getSnapshot().trades[0].estimate).toBeUndefined();
        await moves(-1);
        expect(session.getSnapshot()).toMatchObject({
            level: 1,
            nextStake: 2.1,
            provisional: true,
            profit: 0,
            losses: 0,
            exposure: 1,
            trades: [{ direction: sign > 0 ? 'Rise' : 'Fall', estimate: 'Lost', status: 'Sending', level: 0 }],
        });
        await moves(1, 1, 1);
        expect(orders().map(order => order.price)).toEqual([1, 2.1]);
        expect(session.getSnapshot()).toMatchObject({ exposure: 3.1, open: 2 });
        await moves(1);
        expect(orders()).toHaveLength(2);
        // The winning exit at tick 8 also qualifies for a new signal.
        await moves(1);
        expect(orders().map(order => order.price)).toEqual([1, 2.1, 1]);
        expect(session.getSnapshot()).toMatchObject({
            open: 3,
            exposure: 4.1,
            wins: 0,
            losses: 0,
            trades: [{ level: 0 }, { estimate: 'Won', level: 1 }, { estimate: 'Lost', level: 0 }],
        });
        session.stop();
        await moves(1, 1);
        await settle(1, 2, -1);
        await settle(2, 7, 2);
        await settle(3, 9, 0.95);
        expect(session.getSnapshot()).toMatchObject({ open: 0, wins: 2, losses: 1, profit: 1.95, exposure: 0 });
    });

    it('replaces an estimated loss with the matching confirmed loss without multiplying twice', async () => {
        const { moves, settle } = replay();
        await moves(1, -1, -1);
        await settle(1, 2, -1);
        expect(session.getSnapshot()).toMatchObject({ nextStake: 2.1, level: 1, provisional: false, profit: -1 });
        await moves(1, 1, 1);
        expect(orders().map(order => order.price)).toEqual([1, 2.1]);
        session.stop();
        await moves(1, 1);
        await settle(2, 7, 2);
    });

    it('corrects a shifted fill in order even when the older loss settles last', async () => {
        const { moves, settle } = replay();
        await moves(1, -1, -1, 1, 1, 1, -1, -1);
        expect(session.getSnapshot()).toMatchObject({ nextStake: 4.41, level: 2, provisional: true });
        await moves(1);
        // Deriv used ticks 8-9, a win, instead of the estimated loss on ticks 7-8.
        await settle(2, 8, 2);
        expect(session.getSnapshot()).toMatchObject({ nextStake: 1, level: 0, open: 1 });
        await settle(1, 2, -1);
        expect(session.getSnapshot()).toMatchObject({ nextStake: 1, level: 0, provisional: false, profit: 1 });
    });

    it('keeps pending loss exposure reserved and stops if the full increased stake cannot fit', async () => {
        const { moves, settle } = replay(1, 3);
        await moves(1, -1, -1, 1, 1, 1);
        expect(orders()).toHaveLength(1);
        expect(session.getSnapshot()).toMatchObject({ exposure: 1, open: 1, profit: 0 });
        await settle(1, 2, -1);
        expect(session.getSnapshot()).toMatchObject({ running: false, profit: -1, exposure: 0 });
    });

    it('discards a higher quote if a corrected win arrives before the buy', async () => {
        const { moves, settle } = replay();
        await moves(1, -1, -1, 1, 1);
        const delayed = pending();
        send.mockReturnValueOnce(delayed.promise);
        await moves(1);
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ proposal: 1, amount: 2.1 }));
        await settle(1, 3, 0.95);
        delayed.resolve(priced(2.1));
        await flush();
        expect(orders()).toHaveLength(1);
        await moves(1);
        expect(orders().map(order => order.price)).toEqual([1, 1]);
        session.stop();
        await moves(1, 1);
        await settle(2, 8, 0.95);
    });
});
