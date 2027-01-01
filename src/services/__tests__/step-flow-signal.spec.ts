import { analyseStepFlow, isStepQuoteAcceptable } from '../step-flow-signal';

const now = 1_800_000_000;
function prices(moves: string, step = 0.1) {
    const ticks = [{ epoch: now - moves.length, quote: 5000 }];
    for (const move of moves) {
        const prev = ticks[ticks.length - 1];
        ticks.push({ epoch: prev.epoch + 1, quote: prev.quote + (move === '+' ? step : -step) });
    }
    return ticks;
}

describe('Step Index movement filter', () => {
    test.each([0.1, 0.2, 0.3, 0.4, 0.5])('accepts mirrored trends at the fixed %s step', step => {
        const rising = prices('++-++-+--+++', step);
        const falling = prices('--+--+-++---', step);
        expect(analyseStepFlow(rising, now, step)).toMatchObject({
            direction: 'CALL',
            moves: 12,
            up: 8,
            down: 4,
            streak: 3,
            latest: rising[12],
        });
        expect(analyseStepFlow(falling, now, step)).toMatchObject({
            direction: 'PUT',
            moves: 12,
            up: 4,
            down: 8,
            streak: -3,
            latest: falling[12],
        });
    });

    test.each([
        '+-+-+-+-+-+-', // Choppy.
        '++++++++--++', // Only two of the latest four rise.
        '++++++++++-+', // Latest two disagree.
        '-----+++++++', // Only seven of the last twelve rise.
        '-----------+', // Reversal on the latest move.
    ])('withholds a direction for %s', path => {
        expect(analyseStepFlow(prices(path), now).direction).toBeNull();
    });

    test('does not signal on empty, incomplete or stale history or an invalid clock', () => {
        expect(analyseStepFlow([], now)).toMatchObject({ latest: null, direction: null, moves: 0 });
        expect(analyseStepFlow(prices('+'.repeat(11)), now)).toMatchObject({ moves: 11, direction: null });
        for (const time of [now - 2, now + 3, NaN, Infinity]) {
            expect(analyseStepFlow(prices('+'.repeat(12)), time).direction).toBeNull();
        }
    });

    test.each([-2, -1, 1])('rebuilds the full window after a discontinuity of %s seconds', offset => {
        const ticks = prices('+'.repeat(17));
        ticks[4].epoch += offset;
        expect(analyseStepFlow(ticks.slice(0, -1), now - 1)).toMatchObject({ direction: null, moves: 11 });
        expect(analyseStepFlow(ticks, now)).toMatchObject({ direction: 'CALL', moves: 12, streak: 12 });
    });

    test('discards corrupt prices, wrong step sizes and fractional timestamp values', () => {
        const ticks = prices('-'.repeat(12));
        expect(analyseStepFlow(ticks, now, 0.2).direction).toBeNull();
        for (const quote of [0, -1, NaN, Infinity, ticks[11].quote, ticks[11].quote + 0.3]) {
            ticks[12].quote = quote;
            expect(analyseStepFlow(ticks, now)).toMatchObject({ direction: null });
        }
        ticks[12] = { quote: ticks[11].quote - 0.1, epoch: now + 0.1 };
        expect(analyseStepFlow(ticks, now)).toMatchObject({ direction: null, latest: null });
    });
});

describe('Step Index quote guard', () => {
    test.each([
        [10, 19.53, 10, true],
        [10, 18.5, 10, true],
        [10, 18.49, 10, false],
        [10, 19.53, 9.99, false],
        [0, 19.53, 10, false],
        [NaN, 19.53, 10, false],
        [10, Infinity, 10, false],
        [10, 19.53, Infinity, false],
    ])('ask %s, payout %s, stake limit %s', (ask, payout, stake, expected) => {
        expect(isStepQuoteAcceptable(ask, payout, stake)).toBe(expected);
    });
});
