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
