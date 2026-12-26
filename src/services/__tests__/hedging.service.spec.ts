import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { HedgingSession } from '../hedging.service';

jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({
    api_base: { api: { connection: { readyState: 1 }, send: jest.fn() }, is_running: false },
}));
jest.mock('@/external/bot-skeleton/services/api/observables/connection-status-stream', () => ({
    authData$: { getValue: () => ({ loginid: 'VRTC1' }) },
}));
jest.mock('@/external/bot-skeleton/services/tradeEngine/utils/market-rotation', () => ({
    getRotationOrder: () => undefined,
}));
jest.mock('@/components/shared/utils/config/config', () => ({}));
jest.mock('@/components/shared/utils/currency/currency', () => ({ getDecimalPlaces: () => 2 }));

const market = { symbol: 'R_100', name: 'Volatility 100 Index' };
const settings = { symbol: market.symbol, stake: 1, multiplier: 2, takeProfit: 1, stopLoss: 5 };
const send = api_base.api.send as jest.Mock;

function untilStopped(session: HedgingSession) {
    return new Promise<void>(resolve => {
        const unsubscribe = session.subscribe(() => {
            if (!session.getSnapshot().running) {
                unsubscribe();
                resolve();
            }
        });
    });
}

beforeEach(() => send.mockReset());

it('continues after different exit ticks, applies martingale after two losses, and stops at take profit', async () => {
    let contractId = 0;
    send.mockImplementation(async request => {
        if (request.proposal) return { proposal: { id: request.contract_type, ask_price: request.amount } };
        if (request.buy) return { buy: { contract_id: ++contractId } };
        const won = request.contract_id === 4;
        return {
            proposal_open_contract: {
                is_sold: 1,
                status: won ? 'won' : 'lost',
                profit: won ? 5 : request.contract_id === 3 ? -2 : -1,
                entry_spot: 123,
                entry_spot_time: 100,
                exit_spot: 124,
                exit_spot_time: 103 + request.contract_id,
            },
        };
    });
    const session = new HedgingSession();
    const done = untilStopped(session);
    session.start({ ...settings, stopLoss: 10 }, [market], 'VRTC1', 'USD');
    await done;

    expect(send.mock.calls.map(([request]) => request.contract_type ?? request.buy ?? request.contract_id))
        .toEqual(['RUNHIGH', 'RUNLOW', 'RUNHIGH', 'RUNLOW', 1, 2, 'RUNHIGH', 'RUNLOW', 'RUNHIGH', 'RUNLOW', 3, 4]);
    expect(send.mock.calls[0][0]).toMatchObject({ duration: 3, duration_unit: 't', underlying_symbol: market.symbol });
    expect(send.mock.calls[1][0]).toMatchObject({ duration: 2, duration_unit: 't', underlying_symbol: market.symbol });
    expect(session.getSnapshot()).toMatchObject({
        nextStake: 1,
        profit: 1,
        status: 'Take profit reached.',
        pairs: [{ alignment: 'matched', stake: 2 }, { alignment: 'matched', stake: 1 }],
    });
});

it('avoids both purchases if only one proposal is available', async () => {
    send.mockResolvedValueOnce({ proposal: { id: 'RUNHIGH', ask_price: 1 } })
        .mockResolvedValueOnce({ error: { message: 'Duration unavailable.' } });
    const session = new HedgingSession();
    const done = untilStopped(session);
    session.start(settings, [market], 'VRTC1', 'USD');
    await done;
    expect(send).toHaveBeenCalledTimes(2);
    expect(session.getSnapshot()).toMatchObject({ status: 'Duration unavailable.', pairs: [] });
});

it('quotes two-tick Rise and Fall and submits their two purchases together', async () => {
    const stepMarket = { symbol: 'stpRNG', name: 'Step Index 100' };
    send.mockResolvedValueOnce({ proposal: { id: 'rise-quote', ask_price: 1 } })
        .mockResolvedValueOnce({ proposal: { id: 'fall-quote', ask_price: 1 } })
        .mockResolvedValue({ error: { message: 'Purchase rejected in test.' } });
    const session = new HedgingSession();
    const done = untilStopped(session);
    expect(() => session.start({ ...settings, mode: 'riseFall' }, [market], 'VRTC1', 'USD')).toThrow();
    session.start({ ...settings, symbol: stepMarket.symbol, mode: 'riseFall' }, [stepMarket], 'VRTC1', 'USD');
    await done;

    expect(send.mock.calls.map(([request]) => request)).toEqual([
        expect.objectContaining({ contract_type: 'CALL', duration: 2, duration_unit: 't', underlying_symbol: stepMarket.symbol }),
        expect.objectContaining({ contract_type: 'PUT', duration: 2, duration_unit: 't', underlying_symbol: stepMarket.symbol }),
        { buy: 'rise-quote', price: 1 },
        { buy: 'fall-quote', price: 1 },
    ]);
    expect(session.getSnapshot().pairs).toMatchObject([{ mode: 'riseFall' }]);
});
