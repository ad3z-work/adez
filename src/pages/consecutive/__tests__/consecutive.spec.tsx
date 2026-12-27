import { useApiBase } from '@/hooks/useApiBase';
import { watchConsecutivePreview } from '@/services/consecutive-preview';
import { alternatingSession, consecutiveSession, type DigitEntryState, initialDigitEntryState } from '@/services/digit-entry.service';
import { fireEvent, render, screen, within } from '@testing-library/react';
import Consecutive from '../consecutive';

jest.mock('@/hooks/useStore', () => ({ useStore: () => ({ run_panel: {} }) }));
jest.mock('@/hooks/useApiBase', () => ({ useApiBase: jest.fn() }));
jest.mock('../../digit-entry/use-volatility-markets', () => {
    const markets = [
        { name: 'Volatility 10 Index', symbol: 'R_10' },
        { name: 'Volatility 50 (1s) Index', symbol: '1HZ50V' },
    ];
    return { useVolatilityMarkets: () => ({ markets, marketError: '', retryMarkets: jest.fn() }) };
});
jest.mock('@/services/consecutive-preview', () => ({
    watchConsecutivePreview: jest.fn(),
}));
jest.mock('@/services/digit-entry.service', () => {
    const actual = jest.requireActual('@/services/digit-entry.service');
    return {
        ...actual,
        subscribeToDigitEntry: () => () => undefined,
        alternatingSession: { start: jest.fn(), getSnapshot: () => actual.initialDigitEntryState },
        consecutiveSession: { start: jest.fn(), stop: jest.fn(), getSnapshot: jest.fn(), clearHistory: jest.fn() },
    };
});

const account = { loginid: 'VRTC123', currency: 'USD', is_virtual: true };
const cleanup = jest.fn();
const snapshot = jest.mocked(consecutiveSession.getSnapshot);

beforeEach(() => {
    jest.useFakeTimers();
    snapshot.mockReturnValue(initialDigitEntryState);
    (useApiBase as jest.Mock).mockReturnValue({ isAuthorized: true, authData: account });
    jest.mocked(watchConsecutivePreview).mockImplementation((symbols, emit) => {
        emit(symbols.map(symbol => ({ symbol, digits: [6, 8, 6], updated: Date.now() })));
        return cleanup;
    });
});

afterEach(() => {
    jest.useRealTimers();
});

test('the public scanner updates both streaks immediately without creating orders or reconnecting', () => {
    (useApiBase as jest.Mock).mockReturnValue({ isAuthorized: false });
    const { unmount } = render(<Consecutive />);
    const row = screen.getByText('Volatility 10').closest('button');
    expect(row).toHaveTextContent('3/3');
    expect(screen.queryByRole('button', { name: 'Start bot' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Contract' }), { target: { value: 'all' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Reverse' }));
    expect(row).toHaveTextContent('Odd + Under 5');
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('R_10')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Consecutive digits' }), { target: { value: '4' } });
    expect(row).toHaveTextContent('1 away');
    expect(watchConsecutivePreview).toHaveBeenCalledTimes(1);
    expect(consecutiveSession.start).not.toHaveBeenCalled();
    jest.advanceTimersByTime(9000);
    fireEvent.click(screen.getByRole('radio', { name: 'Continue' }));
    expect(row).toHaveTextContent('Delayed');
    expect(row).not.toHaveTextContent('1 away');
    unmount();
    expect(cleanup).toHaveBeenCalledTimes(1);
});

test('passes only the saved markets and chosen strategy to the trading session', () => {
    const { container } = render(<Consecutive />);
    // jsdom has the element but does not implement the modal methods.
    const dialog = container.querySelector('dialog');
    dialog.showModal = () => {
        dialog.open = true;
    };
    dialog.close = () => {
        dialog.open = false;
    };
    fireEvent.click(screen.getByRole('button', { name: /Markets/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.getByRole('button', { name: 'Apply selection' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Volatility 50 (1s) Index' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply selection' }));
    expect(screen.queryByRole('button', { name: /Volatility 10/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Contract' }), { target: { value: 'bothBarriers' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Consecutive digits' }), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Reverse' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Base stake' }), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start bot' }));
    expect(consecutiveSession.start).toHaveBeenCalledWith(
        expect.objectContaining({
            symbols: ['1HZ50V'],
            consecutive: true,
            bothBarriers: true,
            allContracts: false,
            streakLength: 5,
            reverseStreak: true,
            stake: 2,
            multiplier: 2.1,
            after: 1,
            stopLoss: 5,
            takeProfit: 5,
        }),
        account.loginid,
        account.currency
    );
});

test('while running, renders the bot’s reset progress and outstanding orders without subscribing to a preview', () => {
    const state: DigitEntryState = {
        ...initialDigitEntryState,
        account: account.loginid,
        running: true,
        activeMarket: 'R_10',
        openOrders: 1,
        outstandingStake: 2.1,
        entryMatches: 2,
        entryOrdersSent: 1,
        settings: {
            consecutive: true,
            symbols: ['R_10'],
            contract: 'DIGITEVEN',
            streakLength: 3,
            reverseStreak: true,
            entry: 0,
            stake: 1,
            takeProfit: 5,
            stopLoss: 5,
            multiplier: 2.1,
            after: 1,
        },
        markets: [
            {
                symbol: 'R_10',
                name: 'Volatility 10 Index',
                ticks: 3,
                digits: [1, 3, 7],
                updated: Date.now(),
                progress: { primary: 0, secondary: 0 },
            },
        ],
    };
    snapshot.mockReturnValue(state);
    render(<Consecutive />);
    const row = screen.getByText('Volatility 10').closest('button');
    expect(row).toHaveTextContent('Trading');
    expect(row).toHaveTextContent('0/3');
    expect(watchConsecutivePreview).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox', { name: 'Contract' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Markets/ })).toBeDisabled();
    expect(screen.getByText('Open stake').parentElement).toHaveTextContent('2.10 USD');
    fireEvent.click(screen.getByRole('button', { name: 'Trades' }));
    expect(within(screen.getByText('Blocked matches').parentElement).getByText('1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop bot' }));
    expect(consecutiveSession.stop).toHaveBeenCalledTimes(1);
});

test('stopped sessions with pending trades disable Start and keep estimates separate from confirmed profit', () => {
    snapshot.mockReturnValue({
        ...initialDigitEntryState,
        account: account.loginid,
        running: false,
        stopping: true,
        profit: 1,
        liveProfit: 1.9,
        riskFloor: -1,
        unpricedOrders: 1,
        openOrders: 2,
        activeMarket: 'R_10',
    });
    render(<Consecutive />);
    expect(screen.getByText('Stopped · settling')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start bot' })).toBeDisabled();
    expect(screen.getByText('Volatility 10').closest('button')).not.toHaveTextContent('Trading');
    expect(screen.getByText('Confirmed P/L').parentElement).toHaveTextContent('1.00 USD');
    const risk = screen.getByLabelText('Live risk estimate');
    expect(risk).toHaveTextContent('1.90 USD');
    expect(risk).toHaveTextContent('-1.00 USD');
    expect(risk).toHaveTextContent('Awaiting outcome or payout: 1');
    fireEvent.submit(document.getElementById('cs-settings'));
    expect(consecutiveSession.start).not.toHaveBeenCalled();
});

test('a clean idle session enables Start without waiting for a feed response', () => {
    render(<Consecutive />);
    expect(screen.getByRole('button', { name: 'Start bot' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Start bot' }));
    expect(consecutiveSession.start).toHaveBeenCalledTimes(1);
});

test('Alternating passes a separate rotation threshold and retains martingale settings', () => {
    render(<Consecutive alternating />);
    fireEvent.change(screen.getByLabelText('Switch market'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('Losses before switching'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start bot' }));
    expect(alternatingSession.start).toHaveBeenCalledWith(
        expect.objectContaining({ symbols: ['R_10', '1HZ50V'], rotateAfterLosses: 4, after: 1, multiplier: 2.1 }),
        account.loginid,
        account.currency
    );
    expect(consecutiveSession.start).not.toHaveBeenCalled();
});

test('the filter and random order survive contract changes and submit independently', () => {
    render(<Consecutive alternating />);
    fireEvent.change(screen.getByLabelText('Consecutive digits'), { target: { value: 'off' } });
    fireEvent.change(screen.getByLabelText('Market order'), { target: { value: 'random' } });
    fireEvent.change(screen.getByLabelText('Contract'), { target: { value: 'DIGITODD' } });
    expect(screen.queryByLabelText('Streak length')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start bot' }));
    expect(alternatingSession.start).toHaveBeenCalledWith(
        expect.objectContaining({ randomMarkets: true, skipStreak: true, contract: 'DIGITODD' }),
        account.loginid, account.currency
    );
});
