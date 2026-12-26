import { digitEntryRisk } from '../digit-entry-risk';

test('keeps confirmed, indicative and maximum-loss values separate in currency units', () => {
    const result = digitEntryRisk(
        0.3,
        [
            { stake: 0.1, won: false },
            { stake: 0.2, payout: 0.38, won: true },
            { stake: 1, won: true },
            { stake: 2 },
            { stake: 50, won: false, settled: true },
        ],
        [0.1, 0.2, 1, 2],
        2
    );
    expect(result).toEqual({ liveProfit: 0.38, riskFloor: -3, unpricedOrders: 2 });
});

test('clearing pending orders leaves only confirmed profit', () => {
    expect(digitEntryRisk(-0.1 - 0.2, [], [], 2)).toEqual({ liveProfit: -0.3, riskFloor: -0.3, unpricedOrders: 0 });
});
