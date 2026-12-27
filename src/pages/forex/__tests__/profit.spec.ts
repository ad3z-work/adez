import { periodsAt, progress, reached, reconcile, saveContract, totals } from '../profit';

test('UTC month rollover retains the previous month within the same Monday week', () => {
    const now = Date.UTC(2026, 9, 1);
    expect(periodsAt(now)).toEqual([now, Date.UTC(2026, 8, 28), now]);
    expect(totals({ a: null, b: { time: now - 1, profit: 5 }, c: { time: now, profit: -2 } }, now, 2))
        .toEqual([-2, 3, -2]);
    expect(periodsAt(Date.UTC(2026, 9, 5))[1]).toBe(Date.UTC(2026, 9, 5));
    expect(reached([10, 3, 20], [0, 3, 30])).toBe('Weekly');
    expect(reached([10, 3, 20], [0, 0, 0])).toBeUndefined();
});

test('pending purchases settle once per account', async () => {
    const send = jest.fn().mockResolvedValue({ proposal_open_contract: {
        contract_id: 123, is_sold: 1, profit: '2.35', sell_time: Math.floor(Date.now() / 1000),
    } });
    saveContract('test-fx', 123);
    expect(progress('test-fx', 2).pending).toBe(1);
    await reconcile('test-fx', { send }, () => true);
    saveContract('test-fx', 123);
    await reconcile('test-fx', { send }, () => true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(progress('test-fx', 2)).toEqual({ pending: 0, values: [2.35, 2.35, 2.35] });
    expect(progress('other-fx', 2).values).toEqual([0, 0, 0]);
});
