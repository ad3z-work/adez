import { digitEntrySession, initialDigitEntryState } from '@/services/digit-entry.service';
import { fireEvent, render, screen } from '@testing-library/react';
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
        digitEntrySession: { start: jest.fn(), getSnapshot: jest.fn(() => actual.initialDigitEntryState) },
        subscribeToDigitEntry: () => () => undefined,
    };
});

beforeEach(() => {
    jest.mocked(digitEntrySession.start).mockClear();
    jest.mocked(digitEntrySession.getSnapshot).mockReturnValue(initialDigitEntryState);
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
    const fastExecution = screen.getByRole('combobox', { name: 'Fast execution' });
    expect(fastExecution).toHaveValue('on');
    fireEvent.click(start);

    expect(digitEntrySession.start).toHaveBeenCalledWith(expect.objectContaining({
        symbols: ['R_10', '1HZ75V'],
        fastExecution: true,
        multiplier: 2.1,
    }), 'VRTC1', 'USD');
});

test('respects an explicit Off selection when starting', async () => {
    render(<DigitEntry />);
    await screen.findByRole('checkbox', { name: 'Volatility 10 Index' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Fast execution' }), { target: { value: 'off' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(digitEntrySession.start).toHaveBeenCalledWith(expect.objectContaining({ fastExecution: false }), 'VRTC1', 'USD');
});

test('restores a previous Off setting and shows the active market reservations', async () => {
    jest.mocked(digitEntrySession.getSnapshot).mockReturnValue({
        ...initialDigitEntryState,
        account: 'VRTC1',
        activeMarket: 'R_10',
        openOrders: 2,
        outstandingStake: 3.1,
        settings: {
            symbols: ['R_10'], contract: 'DIGITEVEN', entry: 4,
            fastExecution: false, stake: 1, takeProfit: 5, stopLoss: 5, multiplier: 2.1, after: 1,
        },
    });
    render(<DigitEntry />);
    await screen.findByRole('checkbox', { name: 'Volatility 10 Index' });
    expect(screen.getByRole('combobox', { name: 'Fast execution' })).toHaveValue('off');
    expect(screen.getByText('Pending / open orders').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByText('Reserved stake').nextElementSibling).toHaveTextContent('3.1 USD');
    expect(screen.getByText('Active market').nextElementSibling).toHaveTextContent('Volatility 10 Index');
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(digitEntrySession.start).toHaveBeenCalledWith(expect.objectContaining({ fastExecution: false }), 'VRTC1', 'USD');
});
