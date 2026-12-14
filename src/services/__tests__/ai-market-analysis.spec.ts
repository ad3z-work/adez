import { analyseMarket, passesQuote, recentPriceMovement } from '../ai-market-analysis';

const ticks = (price: (index: number) => number) =>
    Array.from({ length: 600 }, (_, index) => ({ quote: price(index), epoch: index }));

test('requires a full sample and support from both halves', () => {
    expect(analyseMarket(ticks(i => i).slice(0, 599), 0, false)).toEqual([]);
    const split = analyseMarket(ticks(i => i < 300 ? i : 600 - i), 0, false);
    expect(split.every(signal => signal.conservativeRate < 0.5)).toBe(true);
});

test('offers all six recovery contracts and checks the live break-even threshold', () => {
    const signals = analyseMarket(ticks(i => i), 0, true);
    expect(signals.map(signal => signal.contract)).toEqual(['DIGITOVER', 'DIGITUNDER', 'DIGITEVEN', 'DIGITODD', 'CALL', 'PUT']);
    const rise = signals.find(signal => signal.contract === 'CALL');
    expect(passesQuote(rise.conservativeRate, 1, 2)).toBe(true);
    expect(passesQuote(rise.conservativeRate, 1, 1.05)).toBe(false);
});

test('compares price movement as a proportion of price across market scales', () => {
    const quiet = ticks(i => 10000 + i);
    const active = ticks(i => 100 + (i % 2) * 5);
    expect(recentPriceMovement(quiet)).toBeLessThan(recentPriceMovement(active));
});
