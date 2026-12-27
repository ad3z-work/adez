import { Execution, validate, type Signal, type TradingApi } from '../execution';

const limits = { stake: 2, target: 1, stop: 0.5, currency: 'USD', count: 2 };
const signal = (code = 'EURUSD'): Signal => ({
    code, side: 'Long', entry: 10, target: 12, stop: 9, candle: 300, expires: Date.now() + 30000,
});
const terms = { contracts_for: { available: ['MULTUP', 'MULTDOWN'].map(contract_type => ({
    contract_type, multiplier_range: [100],
})) } };
function setup(count = 2) {
    const send = jest.fn(async (req: Record<string, unknown>) => {
        if (req.contracts_for) return terms;
        if (req.proposal) return { proposal: { id: String(req.underlying_symbol), ask_price: '2' } };
        return { buy: { contract_id: 123 } };
    });
    const halt = jest.fn(), log = jest.fn(), valid = jest.fn(() => true), claim = jest.fn(() => true);
    const bot = new Execution({ ...limits, count }, { send } as TradingApi, valid, log, halt, claim);
    const buys = () => send.mock.calls.filter(([r]) => r.buy);
    return { send, bot, buys, halt, log, valid, claim };
}

test('routes simultaneous signals once per market with broker exits and a hard cap', async () => {
    const { bot, buys, send } = setup();
    await Promise.all([bot.trigger(signal(), 10), bot.trigger(signal(), 11),
        bot.trigger({ ...signal('USDJPY'), side: 'Short', target: 8, stop: 11 }, 9),
        bot.trigger(signal('GBPUSD'), 10)]);
    expect(buys()).toHaveLength(2);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
        underlying_symbol: 'frxUSDJPY', contract_type: 'MULTDOWN', multiplier: 100,
        limit_order: { stop_loss: 0.5, take_profit: 1 },
    }));
    expect(send).toHaveBeenCalledWith({ buy: 'frxEURUSD', price: 2 });
});

test('does not chase a missed move or buy before crossing', async () => {
    const { bot, send } = setup();
    await bot.trigger(signal(), 9);
    await bot.trigger(signal(), 12);
    await bot.trigger({ ...signal(), expires: 0 }, 10);
    expect(send).not.toHaveBeenCalled();
});

test('stop during the proposal prevents purchase', async () => {
    const { bot, send, buys } = setup();
    send.mockResolvedValueOnce(terms).mockImplementationOnce(async () => {
        bot.stop();
        return { proposal: { id: 'id', ask_price: '2' } };
    });
    await bot.trigger(signal(), 10);
    expect(buys()).toHaveLength(0);
});

test('a previous browser claim blocks duplicate orders', async () => {
    const { bot, claim, buys } = setup();
    claim.mockReturnValue(false);
    await bot.trigger(signal(), 10);
    expect(buys()).toHaveLength(0);
});

test('an unconfirmed buy halts without retrying', async () => {
    const { bot, halt, buys, send } = setup();
    send.mockResolvedValueOnce(terms).mockResolvedValueOnce({ proposal: { id: 'a', ask_price: '2' } })
        .mockRejectedValueOnce(new Error('socket closed'));
    await bot.trigger(signal(), 10);
    await bot.trigger(signal(), 10);
    expect(halt).toHaveBeenCalled();
    expect(buys()).toHaveLength(1);
});

test('invalid stake, exit or count cannot start', () => {
    expect(validate(limits, 2)).toBe(true);
    for (const x of [{ stop: 2 }, { stake: 1.001 }, { count: 1.5 }, { target: 0 }])
        expect(validate({ ...limits, ...x }, 2)).toBe(false);
});

test('a fast confirmation does not cancel the other reserved slot', async () => {
    const { bot, send, halt, buys } = setup();
    let resolve!: (value: typeof terms) => void;
    const delayed = new Promise<typeof terms>(done => { resolve = done; });
    send.mockImplementationOnce(() => delayed);
    const pending = bot.trigger(signal(), 10);
    await bot.trigger(signal('GBPUSD'), 10);
    expect(halt).not.toHaveBeenCalled();
    resolve(terms);
    await pending;
    expect(buys()).toHaveLength(2);
    expect(halt).toHaveBeenCalledTimes(1);
});

test('a rejected quote leaves room for a different instrument', async () => {
    const { bot, send, buys } = setup(1);
    send.mockResolvedValueOnce(terms).mockRejectedValueOnce(new Error('Unavailable'));
    await bot.trigger(signal(), 10);
    await bot.trigger(signal('GBPUSD'), 10);
    expect(buys()).toHaveLength(1);
});
