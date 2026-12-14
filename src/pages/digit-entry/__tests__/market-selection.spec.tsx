import { fireEvent, render, screen } from '@testing-library/react';
import { digitEntrySession } from '@/services/digit-entry.service';
import DigitEntry from '../digit-entry';

jest.mock('@/hooks/useStore', () => ({ useStore: () => ({ run_panel: {} }) }));
jest.mock('@/hooks/useApiBase', () => ({
    useApiBase: () => ({ isAuthorized: true, authData: { loginid: 'VRTC1', currency: 'USD', is_virtual: true } }),
}));
jest.mock('@/services/volatility-markets', () => ({
    loadVolatilityMarkets: async () => [
        { symbol: 'R_10', name: 'Volatility 10 Index' },
        { symbol: 'R_25', name: 'Volatility 25 Index' },
        { symbol: '1HZ75V', name: 'Volatility 75 (1s) Index' },
    ],
}));
jest.mock('@/services/digit-entry.service', () => {
    const actual = jest.requireActual('@/services/digit-entry.service');
    return {
        ...actual,
        digitEntrySession: { start: jest.fn(), getSnapshot: () => actual.initialDigitEntryState },
        subscribeToDigitEntry: () => () => undefined,
    };
});

test('requires a market and submits only the checked markets', async () => {
    render(<DigitEntry />);

    const regular = await screen.findByRole('checkbox', { name: 'Volatility 10 Index' });
    const fast = screen.getByRole('checkbox', { name: 'Volatility 75 (1s) Index' });
    const start = screen.getByRole('button', { name: 'Start' });
    expect(regular).toBeChecked();
    expect(fast).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(regular).not.toBeChecked();
    expect(regular.closest('label')).toHaveAttribute('data-selected', 'false');
    expect(start).toBeDisabled();
    fireEvent.click(screen.getByText('Volatility 10 Index'));
    fireEvent.click(fast);
    expect(regular).toBeChecked();
    expect(regular.closest('label')).toHaveAttribute('data-selected', 'true');
    fireEvent.click(start);

    expect(digitEntrySession.start).toHaveBeenCalledWith(expect.objectContaining({
        symbols: ['R_10', '1HZ75V'],
    }), 'VRTC1', 'USD');
});
