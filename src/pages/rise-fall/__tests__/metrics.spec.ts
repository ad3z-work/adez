import { summarize } from '../metrics';

test('chronological drawdown, runs, break-even and returns use settled results', () => {
    const rows = [1, 2, -2, -3, 0, 1, undefined].map((profit, i) => ({
        profit, id: i + 1, time: 60 * (i + 1), side: 'Fall' as const, market: 'R_10', stake: 3,
    })).reverse();
    expect(summarize(rows, 2)).toMatchObject({
        net: -1, gross: 4, losses: 5, mostWins: 2, mostLosses: 2, drawdown: 5,
        wins: 3, lost: 2, even: 1, open: 1, openStake: 3, stake: 21, payout: 17,
        rate: '60.0%', roi: '-5.6%', missing: 7, highLevel: -1,
    });
});
