import { analyseStepTicks } from '../hedging-tick-analysis';

test.each([
    { step: 1, bias: 'Rise', wins: [149, 0] },
    { step: -1, bias: 'Fall', wins: [0, 149] },
])('looks at two-tick outcomes after matching moves and reports $bias', ({ step, bias, wins }) => {
    const ticks = Array.from({ length: 596 }, (_, i) => ({ quote: 1000 + i * step, epoch: i + 1 }));
    const result = analyseStepTicks(ticks);
    expect(result).toMatchObject({ bias, samples: 149, rise: wins[0], fall: wins[1] });
    expect(analyseStepTicks(ticks.slice(0, 10)).bias).toBeUndefined();
});
