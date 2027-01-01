import { afterTrade, MinuteSession, type Settings,validSettings } from '../engine';

const settings: Settings = { side: 'Rise', symbol: 'R_100', currency: 'USD', precision: 2,
    stake: 1, target: 5, loss: 10, multiplier: 2.1 };
const bar = { epoch: 60, open: 10, close: 11, high: 12, low: 8 };
const quote = { proposal: { id: 'q', date_expiry: 180, date_start: 120, ask_price: 1 } };

beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(119000); });
afterEach(() => { jest.useRealTimers(); });

function setup(side: Settings['side'] = 'Rise') {
    const send = jest.fn().mockResolvedValueOnce(quote).mockResolvedValueOnce({ buy: { contract_id: 42 } })
        .mockResolvedValueOnce({ proposal_open_contract: { contract_id: 42, is_sold: 1, date_expiry: 180, profit: '-1' } });
    const settled = jest.fn();
    const done = jest.fn();
    const session = new MinuteSession({ ...settings, side }, { send }, () => true, jest.fn(), settled, done, 60);
    jest.setSystemTime(120250);
    return { send, session, settled, done };
}

test.each(['Rise', 'Fall'] as const)('one %s submission for the next minute only', async side => {
    const { send, session, settled } = setup(side);
    const previous = side === 'Rise' ? bar : { ...bar, close: 9 };
    const pending = session.boundary(previous, 118, 120, 120);
    await session.boundary(previous, 118, 120, 120);
    await jest.advanceTimersByTimeAsync(60000);
    await pending;
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[0][0]).toMatchObject({ date_expiry: 180, contract_type: side === 'Rise' ? 'CALL' : 'PUT' });
    expect(send.mock.calls[1][0]).toEqual({ buy: 'q', price: 1 });
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ id: 42 }), -1, 2.1);
});

test.each([[9, 118, 120], [10, 118, 120], [11, 117, 120], [11, 118, 123]])(
    'skips invalid close or stale feed %i %i %i', async (close, last, tick) => {
        const { send, session } = setup();
        await session.boundary({ ...bar, close }, last, tick, 120);
        expect(send).not.toHaveBeenCalled();
    });

test.each(['late', 'stop', 'wrong expiry'])('blocks purchase after %s', async scenario => {
    const { send, session } = setup();
    if (scenario === 'wrong expiry') send.mockReset().mockResolvedValue({ proposal: { ...quote.proposal, date_expiry: 181 } });
    const promise = session.boundary(bar, 118, 120, 120);
    if (scenario === 'stop') session.stop();
    if (scenario === 'late') jest.advanceTimersByTime(2000);
    await promise;
    expect(send).toHaveBeenCalledTimes(1);
});

test('resets on wins, stops before overshoot and rejects invalid settings', () => {
    expect(afterTrade(settings, -1, 2.1, 2).next).toBe(1);
    expect(afterTrade(settings, 4, 1, 1).reason).toMatch(/Take profit/);
    expect(afterTrade(settings, -9, 1, -1).reason).toMatch(/Stop loss/);
    expect(afterTrade(settings, -7, 2, -2).reason).toMatch(/exceed/);
    expect(validSettings({ ...settings, stake: 1.001 })).toBe(false);
    expect(validSettings({ ...settings, multiplier: Infinity })).toBe(false);
});

test('a settlement inside the next opening window updates stake before the next quote', async () => {
    const { send, session } = setup('Alternating');
    send.mockResolvedValueOnce({ error: { message: 'Second quote refused' } });
    const first = session.boundary(bar, 118, 120, 120);
    await jest.advanceTimersByTimeAsync(59999);
    jest.setSystemTime(180000);
    const second = session.boundary({ ...bar, epoch: 120 }, 178, 180, 180);
    await jest.advanceTimersByTimeAsync(10);
    await Promise.all([first, second]);
    expect(send.mock.calls[3][0]).toMatchObject({ date_expiry: 240, amount: 2.1, contract_type: 'PUT' });
});

test.each([-209, 2500])('uses Deriv opening time despite %i ms of local clock skew', async skew => {
    const { session, send } = setup();
    jest.setSystemTime(120000 + skew);
    const first = session.boundary(bar, 118, 120, 120);
    await jest.advanceTimersByTimeAsync(60000);
    await first;
    expect(send.mock.calls[1][0]).toEqual({ buy: 'q', price: 1 });
});

test('a delayed feed cannot buy when the broker has passed the opening window', async () => {
    const { session, send } = setup();
    send.mockReset().mockResolvedValue({ proposal: { ...quote.proposal, date_start: 122 } });
    await session.boundary(bar, 118, 120, 120);
    expect(send).toHaveBeenCalledTimes(1);
});

test('an interrupted quote cannot buy after the feed reconnects', async () => {
    const { session, send } = setup();
    const first = session.boundary(bar, 118, 120, 120);
    session.invalidateFeed();
    await first;
    expect(send).toHaveBeenCalledTimes(1);
});

test.each([['Rise', 'Fall'], ['Fall', 'Rise'], ['Rise', 'Rise'], ['Fall', 'Fall']] as const)(
    'Alternating starts %s, flips on loss despite %s candle and holds on win', async (first, colour) => {
        const second = first === 'Rise' ? 'Fall' : 'Rise';
        const { session, send, settled } = setup('Alternating');
        expect(validSettings({ ...settings, side: 'Alternating' })).toBe(true);
        send.mockResolvedValueOnce({ proposal: { ...quote.proposal, date_start: 180, date_expiry: 240, ask_price: 2.1 } })
            .mockResolvedValueOnce({ buy: { contract_id: 43 } })
            .mockResolvedValueOnce({ proposal_open_contract: { contract_id: 43, is_sold: 1, date_expiry: 240, profit: 1.8 } })
            .mockResolvedValueOnce({ error: { message: 'End of test' } });
        for (const [i, side] of [first, second].entries()) {
            const start = 120 + i * 60;
            const pending = session.boundary({ ...bar, epoch: start - 60, close: (i ? colour : first) === 'Rise' ? 11 : 9 },
                start - 2, start, start);
            await jest.advanceTimersByTimeAsync(60000);
            await pending;
            expect(send.mock.calls[i * 3][0]).toMatchObject({
                contract_type: side === 'Rise' ? 'CALL' : 'PUT', amount: i ? 2.1 : 1,
            });
            expect(settled.mock.calls[i][0].side).toBe(side);
        }
        await session.boundary({ ...bar, epoch: 180, close: first === 'Rise' ? 11 : 9 }, 238, 240, 240);
        expect(send.mock.calls[6][0]).toMatchObject({ contract_type: second === 'Rise' ? 'CALL' : 'PUT', amount: 1 });
    });

test('Alternating skips flat closes', async () => {
    const { session, send } = setup('Alternating');
    await session.boundary({ ...bar, close: bar.open }, 118, 120, 120);
    expect(send).not.toHaveBeenCalled();
});

test('skips an opening if the first tick or the quoted spot is late', async () => {
    const { session, send } = setup('Alternating');
    await session.boundary(bar, 119, 121, 120);
    expect(send).not.toHaveBeenCalled();
    send.mockReset().mockResolvedValue({ proposal: { ...quote.proposal, date_start: 180, date_expiry: 240, spot_time: 181 } });
    await session.boundary({ ...bar, epoch: 120 }, 179, 180, 180);
    expect(send).toHaveBeenCalledTimes(1);
});

test('consecutive confirmed losses reverse actual purchases even when the first expiry check is still open', async () => {
    const orders: string[] = [];
    const checks = new Map<number, number>();
    const send = jest.fn(async (body: Record<string, unknown>) => {
        if (body.proposal) {
            const expiry = Number(body.date_expiry);
            return { proposal: { id: String(body.contract_type), ask_price: Number(body.amount),
                date_start: expiry - 60, spot_time: expiry - 60, date_expiry: expiry } };
        }
        if (body.buy) {
            orders.push(String(body.buy) + '/' + body.price);
            return { buy: { contract_id: orders.length } };
        }
        const id = Number(body.contract_id);
        const count = checks.get(id) ?? 0;
        checks.set(id, count + 1);
        return { proposal_open_contract: { contract_id: id, date_expiry: 120 + id * 60,
            is_sold: count > 0, profit: id === 1 ? -1 : id === 2 ? -2.1 : 1 } };
    });
    const session = new MinuteSession({ ...settings, side: 'Alternating' }, { send }, () => true,
        jest.fn(), jest.fn(), jest.fn(), 60);
    const tasks = [];
    for (const start of [120, 180, 240]) {
        tasks.push(session.boundary({ ...bar, epoch: start - 60 }, start - 1, start, start));
        await jest.advanceTimersByTimeAsync(59900);
    }
    await jest.advanceTimersByTimeAsync(1000);
    await Promise.all(tasks);
    expect(orders).toEqual(['CALL/1', 'PUT/2.1', 'CALL/4.41']);
    expect(session.plannedDirection).toBe('Rise');
});

test('a missed opening does not discard the opposite direction or martingale stake', async () => {
    const { session, send } = setup('Alternating');
    const first = session.boundary(bar, 118, 120, 120);
    await jest.advanceTimersByTimeAsync(60000);
    await first;
    await session.boundary({ ...bar, epoch: 120 }, 179, 181, 180);
    expect(session.plannedDirection).toBe('Fall');
    send.mockResolvedValueOnce({ error: { message: 'End of test' } });
    await session.boundary({ ...bar, epoch: 180 }, 239, 240, 240);
    expect(send.mock.calls[3][0]).toMatchObject({ contract_type: 'PUT', amount: 2.1 });
});

test.each([['Rise', 9, 'PUT', 2.1, -1], ['Fall', 11, 'CALL', 2.1, -1],
    ['Rise', 11, 'CALL', 1, 0.9], ['Fall', 9, 'PUT', 1, 0.9], ['Rise', 9, 'PUT', 2.1, 0.9]] as const)(
    'fast %s at %i buys %s at %f before delayed settlement of %f', async (side, exit, expected, amount, actual) => {
        let confirm!: (value: unknown) => void;
        const delayed = new Promise(resolve => { confirm = resolve; });
        const send = jest.fn().mockResolvedValueOnce(quote).mockResolvedValueOnce({ buy: { contract_id: 42 } })
            .mockResolvedValueOnce({ proposal_open_contract: { contract_id: 42, date_expiry: 180,
                entry_spot: '10', payout: '1.90', is_sold: 0 } })
            .mockResolvedValueOnce({ proposal: { id: 'second', date_expiry: 240, date_start: 180, ask_price: amount } })
            .mockImplementation(async body => {
                if (body.buy) return { buy: { contract_id: 43 } };
                if (body.contract_id === 42) return delayed;
                return { proposal_open_contract: { contract_id: 43, date_expiry: 240, profit: 1, is_sold: 1 } };
            });
        const settled = jest.fn();
        const done = jest.fn();
        const session = new MinuteSession({ ...settings, fast: true, side: 'Alternating' },
            { send }, () => true, jest.fn(), settled, done, 60);
        const first = session.boundary({ ...bar, close: side === 'Rise' ? 11 : 9 }, 119, 120, 120, 10);
        await jest.advanceTimersByTimeAsync(59999);
        const second = session.boundary({ ...bar, epoch: 120 }, 179, 180, 180, exit);
        await jest.advanceTimersByTimeAsync(5);
        expect(send.mock.calls[3][0]).toMatchObject({ contract_type: expected, amount });
        expect(send).toHaveBeenCalledWith({ buy: 'second', price: amount });
        expect(settled).not.toHaveBeenCalled();
        confirm({ proposal_open_contract: { contract_id: 42, date_expiry: 180, profit: actual, is_sold: 1 } });
        await first;
        expect(settled.mock.calls[0][0].stake).toBe(1);
        await jest.advanceTimersByTimeAsync(60000);
        await second;
        expect(settled.mock.calls[1][0].stake).toBe(amount);
        expect(settled.mock.calls[0][0].level).toBe(0);
        expect(settled.mock.calls[1][0].level).toBe(amount > 1 ? 1 : 0);
        if (actual > 0 && amount > 1) expect(done).toHaveBeenCalledWith(expect.stringMatching(/differed/));
        else expect(done).not.toHaveBeenCalled();
    });

const metal: Settings = { ...settings, symbol: 'frxXAUUSD', side: 'Candle color' };

test('every five-minute contract follows the closed candle and only its stake follows settlement', async () => {
    expect(validSettings(metal)).toBe(true);
    expect(validSettings({ ...metal, symbol: 'frxEURUSD' })).toBe(false);
    const send = jest.fn();
    const session = new MinuteSession(metal, { send }, () => true, jest.fn(), jest.fn(), jest.fn(), 300);
    for (const [start, close, contract, stake, profit] of [
        [600, 9, 'PUT', 1, 0.7], [900, 11, 'CALL', 1, -1], [1200, 11, 'CALL', 2.1, 1.4], [1500, 9, 'PUT', 1, 0.7],
    ] as const) {
        send.mockResolvedValueOnce({ proposal: { id: 'p', date_start: start, date_expiry: start + 300,
            spot_time: start, ask_price: stake } }).mockResolvedValueOnce({ buy: { contract_id: start } })
            .mockResolvedValueOnce({ proposal_open_contract: { contract_id: start, is_sold: 1,
                date_expiry: start + 300, profit } });
        const previous = { ...bar, epoch: start - 300, close };
        const pending = session.boundary(previous, start - 1, start, start);
        await session.boundary(previous, start - 1, start, start);
        await jest.advanceTimersByTimeAsync(300000);
        await pending;
        expect(send.mock.calls[send.mock.calls.length - 3][0]).toMatchObject({ underlying_symbol: metal.symbol, amount: stake,
            contract_type: contract, duration: 5, duration_unit: 'm' });
    }
    expect(send).toHaveBeenCalledTimes(12);
});

test('skips flat, mid-candle and expiry-mismatched five-minute orders', async () => {
    const send = jest.fn().mockResolvedValue({ proposal: { id: 'p', date_start: 900, date_expiry: 1201,
        spot_time: 900, ask_price: 1 } });
    const session = new MinuteSession(metal, { send }, () => true, jest.fn(), jest.fn(), jest.fn(), 300);
    await session.boundary({ ...bar, epoch: 300, close: 10 }, 599, 600, 600);
    await session.boundary({ ...bar, epoch: 600 }, 659, 660, 660);
    expect(send).not.toHaveBeenCalled();
    await session.boundary({ ...bar, epoch: 600 }, 899, 900, 900);
    expect(send).toHaveBeenCalledTimes(1);
});

test('a red close after a losing Fall still buys Fall at the confirmed recovery stake', async () => {
    let resolveLoss!: (value: unknown) => void;
    const confirmation = new Promise(resolve => { resolveLoss = resolve; });
    let quotes = 0;
    const send = jest.fn(async body => {
        if (body.proposal) {
            const start = ++quotes === 1 ? 600 : 900;
            return { proposal: { id: body.contract_type + start, date_start: start, date_expiry: start + 300,
                spot_time: start, ask_price: body.amount } };
        }
        if (body.buy) return { buy: { contract_id: body.buy === 'PUT600' ? 1 : 2 } };
        if (body.contract_id === 1) return confirmation;
        return { proposal_open_contract: { contract_id: 2, is_sold: 1, profit: 1.5, date_expiry: 1200 } };
    });
    const session = new MinuteSession(metal, { send: jest.fn().mockImplementation(send) }, () => true,
        jest.fn(), jest.fn(), jest.fn(), 300);
    const first = session.boundary({ ...bar, epoch: 300, close: 9 }, 599, 600, 600);
    await jest.advanceTimersByTimeAsync(300000);
    const second = session.boundary({ ...bar, epoch: 600, close: 9 }, 899, 900, 900);
    expect(send.mock.calls.filter(([body]) => body.proposal)).toHaveLength(3);
    expect(send.mock.calls.filter(([body]) => body.buy)).toHaveLength(1);
    resolveLoss({ proposal_open_contract: { contract_id: 1, is_sold: 1, profit: -1, date_expiry: 900 } });
    await first;
    await jest.advanceTimersByTimeAsync(300000);
    await second;
    expect(send.mock.calls.filter(([body]) => body.buy).map(([body]) => body)).toEqual([
        { buy: 'PUT600', price: 1 }, { buy: 'PUT900', price: 2.1 },
    ]);
});

test('a temporary quote failure leaves metals armed for the next opening', async () => {
    const send = jest.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({});
    const done = jest.fn();
    const session = new MinuteSession(metal, { send }, () => true, jest.fn(), jest.fn(), done, 300);
    await session.boundary({ ...bar, epoch: 300 }, 599, 600, 600);
    await session.boundary({ ...bar, epoch: 600 }, 899, 900, 900);
    expect(send).toHaveBeenCalledTimes(2);
    expect(done).not.toHaveBeenCalled();
    session.stop();
    expect(done).toHaveBeenCalledWith('Stopped.');
});

const opening = (start: number, amount = 1) => ({ proposal: { id: String(start), date_start: start,
    date_expiry: start + 300, spot_time: start, ask_price: amount } });

test.each(['reply', 'exception'])('metals survive explicit price rejection by %s and preserve progression', async kind => {
    const send = jest.fn().mockResolvedValueOnce(opening(600)).mockResolvedValueOnce({ buy: { contract_id: 88 } })
        .mockResolvedValueOnce({}).mockResolvedValueOnce({ proposal_open_contract: {
            contract_id: 88, date_expiry: 900, profit: -1, is_sold: 1 } }).mockResolvedValueOnce(opening(1200, 2.1));
    const rejected = { error: { code: 'PriceMoved' } };
    if (kind === 'reply') send.mockResolvedValueOnce(rejected);
    else send.mockRejectedValueOnce(rejected);
    send.mockResolvedValueOnce(opening(1500, 2.1)).mockResolvedValueOnce({ buy: { contract_id: 99 } })
        .mockResolvedValueOnce({ proposal_open_contract: { contract_id: 99, date_expiry: 1800, profit: 1.6, is_sold: 1 } });
    const done = jest.fn(), settled = jest.fn();
    const session = new MinuteSession(metal, { send }, () => true, jest.fn(), settled, done, 300);
    for (const start of [600, 1200, 1500]) {
        const order = session.boundary({ ...bar, epoch: start - 300, close: 9 }, start - 1, start, start);
        await jest.advanceTimersByTimeAsync(301000);
        await order;
    }
    expect(done).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledTimes(2);
    expect(settled).toHaveBeenLastCalledWith(expect.objectContaining({ id: 99, side: 'Fall', stake: 2.1 }), 0.6, 1);
    expect(send.mock.calls.filter(([body]) => body.buy)).toHaveLength(3);
});

test('metals never retry a purchase whose result is unknown', async () => {
    const send = jest.fn().mockResolvedValueOnce(opening(600)).mockRejectedValueOnce(new Error('Socket lost'));
    const done = jest.fn();
    const session = new MinuteSession(metal, { send }, () => true, jest.fn(), jest.fn(), done, 300);
    await session.boundary({ ...bar, epoch: 300 }, 599, 600, 600);
    await session.boundary({ ...bar, epoch: 600 }, 899, 900, 900);
    expect(done).toHaveBeenCalledWith(expect.stringContaining('Check your Deriv account'));
    expect(send).toHaveBeenCalledTimes(2);
});

test.each([
    [0.7, 'CALL', 1], [-1, 'CALL', 2.1],
] as const)('streamed profit %f releases the prepared %s order when the first chart tick is late', async (profit, side, amount) => {
    jest.setSystemTime(600000);
    let receive!: (reply: import('../engine').Reply) => void;
    const unsubscribe = jest.fn();
    const send = jest.fn().mockImplementation(body => {
        if (body.proposal) {
            const start = Date.now() / 1000;
            return Promise.resolve({ proposal: { ...opening(start, body.amount).proposal, id: body.contract_type + start } });
        }
        if (body.buy) return Promise.resolve({ buy: { contract_id: body.buy === 'PUT600' ? 1 : 2 } });
        return new Promise(() => undefined);
    });
    const session = new MinuteSession(metal, { send, watchSale: (_, callback) => {
        receive = callback;
        return unsubscribe;
    } }, () => true, jest.fn(), jest.fn(), jest.fn(), 300);
    const first = session.boundary({ ...bar, epoch: 300, close: 9 }, 599, 600, 600);
    await jest.advanceTimersByTimeAsync(301000);
    expect(send.mock.calls.filter(([body]) => body.proposal)).toHaveLength(5);
    const current = { ...bar, epoch: 600 };
    const second = session.boundary(current, 899, 901, 900);
    await session.boundary(current, 899, 901, 900);
    expect(send.mock.calls.filter(([body]) => body.buy)).toHaveLength(1);
    receive({ proposal_open_contract: { contract_id: 1, is_sold: 1, date_expiry: 900, profit } });
    await first;
    await jest.advanceTimersByTimeAsync(0);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(send.mock.calls.filter(([body]) => body.buy).map(([body]) => body)).toEqual([
        { buy: 'PUT600', price: 1 }, { buy: side + '900', price: amount },
    ]);
    session.stop();
    receive({ proposal_open_contract: { contract_id: 2, is_sold: 1, date_expiry: 1200, profit: 1 } });
    await second;
    expect(unsubscribe).toHaveBeenCalledTimes(2);
});

test('fresh ticks rearm metals after a skipped candle and reconnect without sending duplicate purchases', async () => {
    jest.setSystemTime(599000);
    const send = jest.fn().mockImplementation(async body => {
        if (body.proposal) return opening(Date.now() / 1000);
        if (body.buy) return { buy: { contract_id: 99 } };
        return { proposal_open_contract: { contract_id: 99, is_sold: 1, date_expiry: 1200, profit: 0.7 } };
    });
    const session = new MinuteSession(metal, { send }, () => true, jest.fn(), jest.fn(), jest.fn(), 300);
    session.observeTick(599);
    await jest.advanceTimersByTimeAsync(1000);
    await session.boundary({ ...bar, epoch: 300, close: 10 }, 599, 600, 600);
    expect(send.mock.calls.filter(([body]) => body.buy)).toHaveLength(0);
    session.observeTick(600);
    session.invalidateFeed();
    session.observeTick(601);
    session.observeTick(602);
    await jest.advanceTimersByTimeAsync(301000);
    expect(send.mock.calls.filter(([body]) => body.proposal)).toHaveLength(4);
    const pending = session.boundary({ ...bar, epoch: 600 }, 899, 901, 900);
    await session.boundary({ ...bar, epoch: 600 }, 899, 901, 900);
    await jest.advanceTimersByTimeAsync(300000);
    await pending;
    expect(send.mock.calls.filter(([body]) => body.buy)).toEqual([[{ buy: '900', price: 1 }]]);
    session.observeTick(1201);
    session.stop();
    const count = send.mock.calls.length;
    await jest.advanceTimersByTimeAsync(300000);
    expect(send).toHaveBeenCalledTimes(count);
});

test('metals cap the recovery stake and stop only at the actual loss limit', () => {
    expect(afterTrade(metal, -7, 2, -2)).toEqual({ net: -9, next: 1, reason: '' });
    expect(afterTrade(metal, -9, 1, -1).reason).toBe('Stop loss reached.');
    expect(afterTrade(metal, -9.95, 0.05, 0.03)).toEqual({ net: -9.92, next: 0.08, reason: '' });
    expect(afterTrade(metal, 4, 1, 1).reason).toBe('Take profit reached.');
});

test.each(['win', 'loss'])('continues for 20 trades after a shifted second %s and cleanup failure', async outcome => {
    jest.setSystemTime(600000);
    const done = jest.fn(), settled = jest.fn();
    let id = 0;
    const send = jest.fn().mockImplementation(async body => {
        if (body.proposal) {
            const start = Date.now() / 1000;
            return { proposal: { ...opening(start, body.amount).proposal, id: body.contract_type + start } };
        }
        if (body.buy) return { buy: { contract_id: ++id } };
        const loss = id % 2 === (outcome === 'loss' ? 0 : 1);
        return { proposal_open_contract: { contract_id: id, is_sold: 1,
            date_expiry: 600 + id * 300 + (id === 2 ? 1 : 0), profit: loss ? -1 : 1.5 } };
    });
    const session = new MinuteSession({ ...metal, target: 100, loss: 100 }, {
        send, watchSale: contract => () => { if (contract === 2) throw new Error('Socket replaced'); },
    }, () => true, jest.fn(), settled, done, 300);
    for (let i = 0; i < 20; i++) {
        const start = 600 + i * 300;
        const pending = session.boundary({ ...bar, epoch: start - 300 }, start - 1, start, start);
        session.observeTick(start);
        await jest.advanceTimersByTimeAsync(300000);
        await pending;
        expect(done).not.toHaveBeenCalled();
        expect(settled).toHaveBeenCalledTimes(i + 1);
    }
    const orders = send.mock.calls.filter(([body]) => body.buy).map(([body]) => body);
    expect(orders).toHaveLength(20);
    expect(orders[2]).toEqual({ buy: 'CALL1200', price: outcome === 'loss' ? 2.1 : 1 });
    expect(orders.map(order => order.buy)).toEqual(Array.from({ length: 20 }, (_, i) => 'CALL' + (600 + 300 * i)));
    expect(settled.mock.calls[1][0].brokerExpiry).toBe(1201);
    session.stop();
});

test.each([[1, 'Take profit'], [-1, 'Stop loss']] as const)('shifted settlement still applies %s limit', async (profit, reason) => {
    const done = jest.fn();
    const send = jest.fn().mockResolvedValueOnce(opening(600)).mockResolvedValueOnce({ buy: { contract_id: 1 } })
        .mockResolvedValueOnce({ proposal_open_contract: { contract_id: 1, is_sold: 1, profit, date_expiry: 901 } });
    const session = new MinuteSession({ ...metal, target: 1, loss: 1 }, { send }, () => true, jest.fn(), jest.fn(), done, 300);
    const pending = session.boundary({ ...bar, epoch: 300 }, 599, 600, 600);
    await jest.advanceTimersByTimeAsync(300000);
    await pending;
    expect(done).toHaveBeenCalledWith(expect.stringContaining(reason));
});

test('a delayed second settlement releases the third order once with the correct loss stake', async () => {
    jest.setSystemTime(600000);
    const done = jest.fn(), settled = jest.fn();
    let id = 0;
    const send = jest.fn().mockImplementation(async body => {
        if (body.proposal) {
            const start = Date.now() / 1000;
            return { proposal: { ...opening(start, body.amount).proposal, id: body.contract_type + start } };
        }
        if (body.buy) return { buy: { contract_id: ++id } };
        const expiry = 600 + id * 300 + (id === 2 ? 1 : 0);
        return { proposal_open_contract: { contract_id: id, is_sold: Date.now() >= expiry * 1000,
            date_expiry: expiry, profit: id === 2 ? -1 : 0.7 } };
    });
    const session = new MinuteSession(metal, { send }, () => true, jest.fn(), settled, done, 300);
    const enter = (start: number) => session.boundary({ ...bar, epoch: start - 300 }, start - 1, start, start);
    const first = enter(600);
    await jest.advanceTimersByTimeAsync(300000);
    await first;
    const second = enter(900);
    await jest.advanceTimersByTimeAsync(300000);
    const third = enter(1200);
    await enter(1200);
    expect(id).toBe(2);
    await jest.advanceTimersByTimeAsync(1600);
    await second;
    expect(id).toBe(3);
    expect(send).toHaveBeenCalledWith({ buy: 'CALL1200', price: 2.1 });
    await jest.advanceTimersByTimeAsync(300000);
    await third;
    expect(settled).toHaveBeenCalledTimes(3);
    expect(done).not.toHaveBeenCalled();
    session.stop();
});

test.each([9, 11])('recovers a missing live opening from matching five-minute bars, close %i', async close => {
    jest.setSystemTime(599000);
    const send = jest.fn(async body => {
        if (body.proposal) return { proposal: { ...opening(600).proposal, id: body.contract_type } };
        if (body.ticks_history) return { candles: [{ ...bar, epoch: 300, close }, { ...bar, epoch: 600 }] };
        if (body.buy) return { buy: { contract_id: 123 } };
        return { proposal_open_contract: { contract_id: 123, is_sold: 1, profit: 0.8, date_expiry: 900 } };
    });
    const session = new MinuteSession({ ...metal, symbol: 'frxXAGUSD' }, { send }, () => true, jest.fn(),
        jest.fn(), jest.fn(), 300);
    session.observeTick(599);
    await jest.advanceTimersByTimeAsync(1600);
    expect(send).toHaveBeenCalledWith({ ticks_history: 'frxXAGUSD', style: 'candles', granularity: 300, end: 'latest', count: 2 });
    await session.boundary({ ...bar, epoch: 300, close }, 599, 601, 600);
    expect(send.mock.calls.filter(([body]) => body.buy)).toEqual([[{ buy: close > 10 ? 'CALL' : 'PUT', price: 1 }]]);
    session.stop();
    await jest.advanceTimersByTimeAsync(301000);
});

test.each(['stop', 'disconnect', 'gap', 'no current bar', 'late', 'flat', 'live first'])(
    'five-minute recovery cannot create a stale or duplicate purchase after %s', async scenario => {
        jest.setSystemTime(599000);
        let resolve!: (reply: import('../engine').Reply) => void;
        const snapshot = new Promise<import('../engine').Reply>(done => { resolve = done; });
        const send = jest.fn(async body => {
            if (body.ticks_history) return snapshot;
            if (body.proposal) return { proposal: { ...opening(600).proposal, id: body.contract_type } };
            if (body.buy) return { buy: { contract_id: 1 } };
            return { proposal_open_contract: { contract_id: 1, is_sold: 1, date_expiry: 900, profit: 0.7 } };
        });
        const session = new MinuteSession(metal, { send }, () => true, jest.fn(), jest.fn(), jest.fn(), 300);
        session.observeTick(599);
        await jest.advanceTimersByTimeAsync(1500);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ ticks_history: metal.symbol }));
        if (scenario === 'stop') session.stop();
        if (scenario === 'disconnect') session.invalidateFeed();
        if (scenario === 'late') await jest.advanceTimersByTimeAsync(3000);
        if (scenario === 'live first') void session.boundary({ ...bar, epoch: 300, close: 9 }, 599, 600, 600);
        const history = [{ ...bar, epoch: scenario === 'gap' ? 60 : 300, close: scenario === 'flat' ? 10 : 11 }];
        if (scenario !== 'no current bar') history.push({ ...bar, epoch: 600 });
        resolve({ candles: history });
        await jest.advanceTimersByTimeAsync(10);
        expect(send.mock.calls.filter(([body]) => body.buy)).toEqual(scenario === 'live first' ? [[{ buy: 'PUT', price: 1 }]] : []);
        session.stop();
        await jest.advanceTimersByTimeAsync(301000);
    }
);

test('a flat close after a loss waits for a color without discarding the recovery stake', async () => {
    const send = jest.fn().mockResolvedValueOnce(opening(600)).mockResolvedValueOnce({ buy: { contract_id: 1 } })
        .mockResolvedValueOnce({ proposal_open_contract: { contract_id: 1, is_sold: 1, date_expiry: 900, profit: -1 } })
        .mockResolvedValueOnce(opening(1200, 2.1)).mockResolvedValueOnce({ buy: { contract_id: 2 } })
        .mockResolvedValueOnce({ proposal_open_contract: { contract_id: 2, is_sold: 1, date_expiry: 1500, profit: 1 } });
    const session = new MinuteSession(metal, { send }, () => true, jest.fn(), jest.fn(), jest.fn(), 300);
    const first = session.boundary({ ...bar, epoch: 300 }, 599, 600, 600);
    await jest.advanceTimersByTimeAsync(300000);
    await first;
    expect(session.plannedDirection).toBeUndefined();
    await session.boundary({ ...bar, epoch: 600, close: 10 }, 899, 900, 900);
    expect(send).toHaveBeenCalledTimes(3);
    const next = session.boundary({ ...bar, epoch: 900 }, 1199, 1200, 1200);
    await jest.advanceTimersByTimeAsync(300000);
    await next;
    expect(send.mock.calls[3][0]).toMatchObject({ contract_type: 'CALL', amount: 2.1 });
    expect(send.mock.calls[4][0]).toEqual({ buy: '1200', price: 2.1 });
    session.stop();
});

test('arming the following candle does not cancel the current opening check after a feed gap', async () => {
    jest.setSystemTime(585000);
    let snapshots = 0;
    const send = jest.fn(async body => {
        if (body.proposal) return { proposal: { ...opening(600).proposal, id: body.contract_type } };
        if (body.ticks_history) {
            const red = { ...bar, epoch: 300, close: 9 };
            return { candles: ++snapshots === 1 ? [red] : [red, { ...bar, epoch: 600 }] };
        }
        if (body.buy) return { buy: { contract_id: 1 } };
        return { proposal_open_contract: { contract_id: 1, is_sold: 1, date_expiry: 900, profit: 0.7 } };
    });
    const session = new MinuteSession(metal, { send }, () => true, jest.fn(), jest.fn(), jest.fn(), 300);
    session.observeTick(585);
    await jest.advanceTimersByTimeAsync(15100);
    await session.boundary({ ...bar, epoch: 300 }, 585, 600, 600);
    session.observeTick(600);
    await jest.advanceTimersByTimeAsync(1000);
    expect(snapshots).toBe(2);
    expect(send.mock.calls.filter(([body]) => body.buy)).toEqual([[{ buy: 'PUT', price: 1 }]]);
    session.stop();
    await jest.advanceTimersByTimeAsync(300000);
});

test('a delayed tick stamped at rollover cannot extend a prepared quote deadline', async () => {
    jest.setSystemTime(599000);
    const send = jest.fn(async body => body.proposal ? opening(600) : {});
    const session = new MinuteSession(metal, { send }, () => true, jest.fn(), jest.fn(), jest.fn(), 300);
    session.observeTick(599);
    await jest.advanceTimersByTimeAsync(5100);
    await session.boundary({ ...bar, epoch: 300 }, 599, 600, 600);
    expect(send.mock.calls.filter(([body]) => body.buy)).toHaveLength(0);
    session.stop();
});
