import { getHedgeMarkets, hedgeAlignment, nextHedgeStake, type HedgeOutcome } from '../hedging-rules';

const loss: HedgeOutcome = { status: 'lost', profit: -2, entry: 123, entryTime: 10, exit: 123, exitTime: 12 };
const win: HedgeOutcome = { ...loss, status: 'won', profit: 1.8 };
const refund: HedgeOutcome = { ...loss, status: 'cancelled', profit: 0 };

describe('Hedging pairs', () => {
    it('lists only Step Index markets for Rise/Fall', () => {
        expect(getHedgeMarkets([
            { symbol: 'R_100', display_name: 'Volatility 100 Index' },
            { underlying_symbol: 'stpRNG2', underlying_symbol_name: 'Step Index 200' },
            { symbol: 'stpRNG', display_name: 'Step Index 100' },
        ], 'riseFall')).toEqual([
            { symbol: 'stpRNG', name: 'Step Index 100' },
            { symbol: 'stpRNG2', name: 'Step Index 200' },
        ]);
    });
    it('resets to base stake on either winning leg even when the net pair loses', () => {
        expect(nextHedgeStake(1, 2, 2, 2, loss, win)).toBe(1);
        expect(nextHedgeStake(1, 2, 2, 2, win, loss)).toBe(1);
    });

    it('increases the stake only after both legs lose', () => {
        expect(nextHedgeStake(1, 2, 1.234, 2, loss, loss)).toBe(2.47);
        expect(nextHedgeStake(1, 2, 2, 2, loss, refund)).toBe(2);
    });

    it('compares entry prices and timestamps independently of the exit', () => {
        expect(hedgeAlignment(loss, win)).toBe('matched');
        expect(hedgeAlignment(loss, { ...win, entryTime: 11 })).toBe('different');
        expect(hedgeAlignment(loss, { ...win, exit: 124 })).toBe('matched');
        expect(hedgeAlignment(loss, { ...win, entryTime: undefined })).toBe('unverified');
    });

    it('includes regular and one-second Volatility markets from both API formats', () => {
        expect(getHedgeMarkets([
            { symbol: 'R_100', display_name: 'Volatility 100 Index' },
            { underlying_symbol: '1HZ10V', underlying_symbol_name: 'Volatility 10 (1s) Index' },
            { symbol: 'BOOM1000', display_name: 'Boom 1000 Index' },
            { symbol: 'R_100', display_name: 'Volatility 100 Index' },
        ])).toEqual([
            { symbol: '1HZ10V', name: 'Volatility 10 (1s) Index' },
            { symbol: 'R_100', name: 'Volatility 100 Index' },
        ]);
    });
});
