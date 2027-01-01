import { enter } from '../order';
import { analyse, qualifies } from '../strategy';

const time = Math.floor(Date.now() / 1000);
const bars = Array.from({ length: 401 }, (_, i) => ({
    epoch: time - (400 - i) * 300, open: i + 1, close: i + 2, high: i + 2, low: i + 1,
}));
const scan = analyse(bars);

test('excludes the forming candle and rejects discontinuous trends', () => {
    expect(scan.side).toBe('Rise');
    expect(scan.samples.Rise.map(s => s.count)).toEqual([180, 200]);
    expect(analyse([...bars.slice(0, 400), { ...bars[400], close: 1 }])).toEqual(scan);
    expect(analyse(bars.filter((_, i) => i !== 395)).side).toBeUndefined();
});

test('requires enough evidence in each half at the quoted payout', () => {
    expect(qualifies(scan.samples.Rise, 1, 1.74)).toBe(true);
    for (const group of [{ count: 99, wins: 99 }, { count: 100, wins: 60 }])
        expect(qualifies([scan.samples.Rise[0], group], 1, 1.74)).toBe(false);
});

test.each(['stop', 'late', 'weak', 'pass'])('quote check %s', async mode => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(time * 1000);
    try {
        let active = true;
        const send = jest.fn().mockImplementationOnce(async () => {
            active = mode !== 'stop';
            if (mode === 'late') clock.mockReturnValue((time + 11) * 1000);
            return { proposal: { id: 'p', date_start: time, date_expiry: time + 300, spot_time: time,
                ask_price: 1, payout: mode === 'weak' ? 1.01 : 1.74 } };
        }).mockResolvedValueOnce({ buy: { contract_id: 42 } });
        const trade = await enter({ send }, scan, 1, 'USD', () => active, jest.fn());
        expect(send).toHaveBeenCalledTimes(mode === 'pass' ? 2 : 1);
        expect(trade?.id).toBe(mode === 'pass' ? 42 : undefined);
    } finally { clock.mockRestore(); }
});
