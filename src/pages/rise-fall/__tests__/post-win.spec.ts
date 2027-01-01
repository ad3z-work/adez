import { type Broker, MinuteSession, type Reply, type Settings } from '../engine';

const settings: Settings = {
    symbol: 'frxXAUUSD', side: 'Candle color', currency: 'USD', precision: 2,
    stake: 10, multiplier: 2.1, target: 10000, loss: 10000000,
};

const bar = (epoch: number, green = true) => ({ epoch, open: 10, close: green ? 11 : 9, high: 11, low: 9 });
const sale = (id: number, profit = 8.4, expiry = 600 + id * 300): Reply => ({
    proposal_open_contract: { contract_id: id, is_sold: 1, date_expiry: expiry, profit: profit.toFixed(2) },
});

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(600000);
});
afterEach(() => { jest.useRealTimers(); });

function setup(options: {
    watchSale?: Broker['watchSale'];
    poll?: (id: number) => Promise<Reply>;
    earlyQuote?: () => boolean;
    history?: (start: number) => Reply;
} = {}) {
    let connected = true;
    let count = 0;
    const settled = jest.fn();
    const stopped = jest.fn();
    const skipped = jest.fn();
    const orders: Array<{ buy: string; price: number }> = [];
    const send = jest.fn(async (body: Record<string, unknown>): Promise<Reply> => {
        const time = Math.floor(Date.now() / 1000);
        if (body.proposal) {
            const start = time - (options.earlyQuote?.() ? 1 : 0);
            return { proposal: { id: String(body.contract_type) + start, ask_price: Number(body.amount),
                date_start: start, date_expiry: start + 300, spot_time: start } };
        }
        if (body.buy) {
            orders.push({ buy: String(body.buy), price: Number(body.price) });
            return { buy: { contract_id: ++count } };
        }
        if (body.ticks_history) return options.history?.(time) ?? {};
        if (body.proposal_open_contract) {
            const id = Number(body.contract_id);
            return options.poll ? options.poll(id) : sale(id);
        }
        throw new Error('Unexpected broker operation');
    });
    const broker: Broker = { send, watchSale: options.watchSale };
    const session = new MinuteSession(settings, broker, () => connected, jest.fn(), settled, stopped,
        300, undefined, undefined, skipped);
    const enter = (start: number, green = true) => session.boundary(bar(start - 300, green), start - 1, start, start);
    return { session, settled, stopped, skipped, orders, send, enter, connect: (value: boolean) => { connected = value; } };
}

test('continues through 100 consecutive wins, including duplicate OHLC updates, at the configured stake', async () => {
    const { enter, session, orders, settled, stopped, skipped } = setup();
    for (let i = 0; i < 100; i++) {
        const start = 600 + 300 * i;
        const order = enter(start, i % 2 === 0);
        await enter(start, i % 2 === 0);
        session.observeTick(start);
        await jest.advanceTimersByTimeAsync(300000);
        await order;
        expect(orders[i]).toEqual({ buy: (i % 2 === 0 ? 'CALL' : 'PUT') + start, price: 10 });
    }
    expect(orders).toHaveLength(100);
    expect(settled).toHaveBeenLastCalledWith(expect.objectContaining({ id: 100 }), 840, 10);
    expect(skipped).not.toHaveBeenCalled();
    expect(stopped).not.toHaveBeenCalled();
    session.stop();
    expect(stopped).toHaveBeenCalledWith('Stopped.');
    expect(jest.getTimerCount()).toBe(0);
});

test('a confirmed win during reauthorization is kept and only the verified account may buy again', async () => {
    let receive!: (reply: Reply) => void;
    const { enter, connect, settled, stopped, orders, session } = setup({
        watchSale: (_, listener) => { receive = listener; return jest.fn(); },
    });
    const first = enter(600);
    await jest.advanceTimersByTimeAsync(299950);
    connect(false);
    receive(sale(1));
    await jest.advanceTimersByTimeAsync(50);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 8.4, 10);
    await first;
    const second = enter(900, false);
    await jest.advanceTimersByTimeAsync(250);
    expect(orders).toHaveLength(1);
    connect(true);
    await jest.advanceTimersByTimeAsync(100);
    expect(orders[1]).toEqual({ buy: 'PUT900', price: 10 });
    expect(stopped).not.toHaveBeenCalled();
    session.stop();
    receive(sale(2));
    await second;
    expect(stopped).toHaveBeenCalledTimes(1);
});

test('refreshes a pre-rollover quote during a delayed win before choosing the stake', async () => {
    let early = false;
    let receive!: (reply: Reply) => void;
    const { session, enter, orders, send, stopped } = setup({
        earlyQuote: () => early,
        poll: () => new Promise(() => undefined),
        watchSale: (_, listener) => { receive = listener; return jest.fn(); },
    });
    const first = enter(600);
    await jest.advanceTimersByTimeAsync(299900);
    early = true;
    await jest.advanceTimersByTimeAsync(100);
    early = false;
    const second = enter(900);
    await jest.advanceTimersByTimeAsync(1200);
    expect(orders).toHaveLength(1);
    expect(send.mock.calls.filter(([body]) => body.contract_type === 'CALL' && body.amount === 10)).toHaveLength(3);
    receive(sale(1));
    await first;
    await jest.advanceTimersByTimeAsync(1);
    expect(orders[1]).toEqual({ buy: 'CALL900', price: 10 });
    expect(stopped).not.toHaveBeenCalled();
    session.stop();
    receive(sale(2));
    await second;
});

test('a broken sale stream and stalled first expiry poll do not consume the next opening', async () => {
    let polls = 0;
    const { enter, orders, session, stopped } = setup({
        watchSale: () => { throw new Error('Connection replaced'); },
        poll: id => ++polls === 1 ? new Promise(() => undefined) : Promise.resolve(sale(id)),
    });
    const first = enter(600);
    await jest.advanceTimersByTimeAsync(300000);
    const second = enter(900);
    await jest.advanceTimersByTimeAsync(1100);
    expect(polls).toBe(2);
    expect(orders).toEqual([{ buy: 'CALL600', price: 10 }, { buy: 'CALL900', price: 10 }]);
    expect(stopped).not.toHaveBeenCalled();
    await first;
    session.stop();
    await jest.advanceTimersByTimeAsync(300000);
    await second;
});

test('keeps checking independent broker bars across a public feed outage after a win', async () => {
    const { session, orders, enter, stopped } = setup({
        history: start => ({ candles: [bar(start - 300, false), bar(start)] }),
    });
    const first = enter(600);
    await jest.advanceTimersByTimeAsync(298000);
    session.invalidateFeed();
    await jest.advanceTimersByTimeAsync(302500);
    await first;
    expect(orders).toEqual([{ buy: 'CALL600', price: 10 }, { buy: 'PUT900', price: 10 }, { buy: 'PUT1200', price: 10 }]);
    expect(stopped).not.toHaveBeenCalled();
    session.stop();
    await jest.advanceTimersByTimeAsync(301000);
    expect(orders).toHaveLength(3);
});

test('an unconfirmed result never spends a guessed stake and late settlement leaves the session armed', async () => {
    let receive!: (reply: Reply) => void;
    const { session, orders, enter, skipped, stopped } = setup({
        watchSale: (_, listener) => { receive = listener; return jest.fn(); },
        poll: () => new Promise(() => undefined),
    });
    const first = enter(600);
    await jest.advanceTimersByTimeAsync(300000);
    const second = enter(900);
    await jest.advanceTimersByTimeAsync(4100);
    await second;
    expect(skipped).toHaveBeenCalledWith(900, expect.stringContaining('Settlement delayed'));
    expect(orders).toHaveLength(1);
    receive(sale(1));
    await first;
    await jest.advanceTimersByTimeAsync(295900);
    const third = enter(1200, false);
    await jest.advanceTimersByTimeAsync(1);
    expect(orders[1]).toEqual({ buy: 'PUT1200', price: 10 });
    expect(stopped).not.toHaveBeenCalled();
    session.stop();
    receive(sale(2, 8.4, 1500));
    await third;
});

test.each(['PriceMoved', 'ProposalExpired'])('refreshes one explicitly rejected %s quote at the opening', async code => {
    let quote = 0;
    const send = jest.fn(async (body: Record<string, unknown>): Promise<Reply> => {
        if (body.proposal) return { proposal: { id: 'q' + ++quote, date_start: 600, date_expiry: 900, spot_time: 600, ask_price: 10 } };
        if (body.buy === 'q1') return { error: { code }, msg_type: 'buy', echo_req: { buy: 'q1' } };
        if (body.buy === 'q2') return { buy: { contract_id: 1 } };
        return sale(1);
    });
    const done = jest.fn();
    const settled = jest.fn();
    const session = new MinuteSession(settings, { send }, () => true, jest.fn(), settled, done, 300);
    const order = session.boundary(bar(300), 599, 600, 600);
    await jest.advanceTimersByTimeAsync(100);
    await session.boundary(bar(300), 599, 600, 600);
    session.stop();
    await jest.advanceTimersByTimeAsync(300000);
    await order;
    expect(send.mock.calls.filter(([body]) => body.buy)).toEqual([[{ buy: 'q1', price: 10 }], [{ buy: 'q2', price: 10 }]]);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith('Stopped.');
});
