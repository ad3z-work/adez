import { fireEvent, render, screen } from '@testing-library/react';
import type { DigitEntryTrade } from '@/services/digit-entry-history';
import TradeHistory from '../trade-history';

test('shows the traded index, outcome and tick comparison and can filter losses', () => {
    const tick = { digit: 8, quote: 123.48, epoch: 12 };
    const win: DigitEntryTrade = {
        key: 'win', sentAt: 1000, market: 'Volatility 10 Index', symbol: 'R_10', contract: 'DIGITEVEN',
        stake: 1, currency: 'USD', trigger: { digit: 4, quote: 123.44, epoch: 11 },
        nextTick: tick, settlement: tick, profit: 0.9, status: 'settled',
    };
    const onClear = jest.fn();
    const { rerender } = render(<TradeHistory onClear={onClear} history={[
        win,
        { ...win, key: 'loss', market: 'Volatility 25 Index', symbol: 'R_25', profit: -1,
            settlement: { digit: 7, quote: 123.47, epoch: 13 } },
    ]} />);
    expect(screen.getByText('Volatility 10 Index')).toBeInTheDocument();
    expect(screen.getByText('Volatility 25 Index')).toBeInTheDocument();
    expect(screen.getByText('Settled on the next observed tick')).toBeInTheDocument();
    expect(screen.getByText('Settled on a different tick')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Result' }), { target: { value: 'loss' } });
    expect(screen.queryByText('Volatility 10 Index')).not.toBeInTheDocument();
    expect(screen.getByText('-1 USD')).toBeInTheDocument();
    const clear = screen.getByRole('button', { name: 'Clear history' });
    fireEvent.click(clear);
    expect(onClear).toHaveBeenCalledTimes(1);
    rerender(<TradeHistory onClear={onClear} history={[]} />);
    expect(clear).toBeDisabled();
    expect(screen.getByText('Trades will appear here as soon as an order is submitted.')).toBeInTheDocument();
});
