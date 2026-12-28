import { clearTrades, readHistory, recover, saveTrade } from '../history';

test('keeps all purchases across runs, updates the same contract and isolates accounts', async () => {
    const trade = { time: 120, stake: 1, side: 'Rise' as const, market: 'Volatility 10 Index' };
    for (let id = 1; id <= 101; id++) saveTrade('demo', { ...trade, id, profit: 1 });
    saveTrade('demo', { ...trade, id: 102 });
    expect(readHistory('demo').rows[0].profit).toBeUndefined();
    expect(readHistory('real').rows).toHaveLength(0);
    const send = jest.fn().mockResolvedValue({ proposal_open_contract: { contract_id: 102, is_sold: 1, profit: '-1' } });
    await recover('demo', { send }, () => true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(readHistory('demo').rows).toHaveLength(102);
    expect(readHistory('demo').rows[0].profit).toBe(-1);
    expect(JSON.parse(localStorage.getItem('demo')!)[101].id).toBe(1);
});

test('clear removes only selected settled trades and persists across reads', () => {
    const trade = { time: 120, stake: 1, side: 'Rise' as const, market: 'Volatility 10 Index' };
    saveTrade('clear-demo', { ...trade, id: 1, profit: 0 });
    saveTrade('clear-demo', { ...trade, id: 2, profit: -1 });
    saveTrade('clear-demo', { ...trade, id: 3 });
    saveTrade('clear-real', { ...trade, id: 1, profit: 1 });
    const selected = new Set([1, 2, 3]);
    saveTrade('clear-demo', { ...trade, id: 4, profit: 1 });
    expect(clearTrades('clear-demo', selected)).toBe(2);
    expect(readHistory('clear-demo').rows.map(t => t.id)).toEqual([4, 3]);
    expect(readHistory('clear-real').rows).toHaveLength(1);
    expect(clearTrades('clear-demo', selected)).toBe(0);
});
