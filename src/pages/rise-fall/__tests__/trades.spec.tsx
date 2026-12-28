import { fireEvent, render, screen } from '@testing-library/react';
import { readHistory, saveTrade } from '../history';
import Trades from '../trades';

jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({ api_base: {} }));
jest.mock('@/external/bot-skeleton/services/api/observables/connection-status-stream', () => ({ authData$: {} }));

test('cancel keeps history and confirm clears all completed pages during a run', () => {
    const key = 'clear-ui';
    const trade = { time: 120, stake: 1, side: 'Fall' as const, market: 'Volatility 10 Index' };
    for (let id = 1; id <= 12; id++) saveTrade(key, { ...trade, id, profit: 1 });
    saveTrade(key, { ...trade, id: 13 });
    render(<Trades account='demo' storage={key} currency='USD' places={2} running />);
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    click('Older');
    click('Clear trades');
    click('Cancel');
    expect(readHistory(key).rows).toHaveLength(13);
    click('Clear trades');
    click('Confirm clear');
    expect(readHistory(key).rows.map(t => t.id)).toEqual([13]);
    expect(screen.getByText('#13')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Clear trades' }).hasAttribute('disabled')).toBe(true);
});

test('full report filters statistics and ledger together without counting open stakes as profits', () => {
    const key = 'report-ui';
    const trade = { time: 120, stake: 1, side: 'Rise' as const, market: 'Volatility 10 Index' };
    saveTrade(key, { ...trade, id: 25, profit: -1, level: 0 });
    saveTrade(key, { ...trade, id: 26, time: 180, stake: 2.1, profit: 1.89, level: 1 });
    saveTrade(key, { ...trade, id: 27, time: 240, stake: 3, market: 'Volatility 50 Index' });
    render(<Trades account='demo' storage={key} currency='USD' places={2} running />);
    const metric = (name: string) => screen.getByText(name).nextElementSibling?.textContent;
    expect(metric('Total profit / loss')).toBe('0.89');
    expect(metric('Highest stake')).toBe('3.00');
    expect(metric('Highest Martingale level')).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Full report' }));
    expect(metric('Unsettled stake')).toBe('3.00');
    fireEvent.change(screen.getByLabelText('Contract ID'), { target: { value: '26' } });
    expect(metric('Total profit / loss')).toBe('1.89');
    expect(screen.queryByText('#25')).toBeNull();
    fireEvent.click(screen.getByText('Reset filters'));
    expect(metric('Total profit / loss')).toBe('0.89');
});
