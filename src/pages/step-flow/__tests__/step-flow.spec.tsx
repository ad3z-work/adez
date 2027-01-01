import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$, isAuthorized$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { trackStepTicks } from '@/services/hedging-tick-analysis';
import { stepFlowSession } from '@/services/step-flow.service';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import StepFlow from '..';

jest.mock('@/components/shared/utils/currency/currency', () => ({ getDecimalPlaces: () => 2 }));
jest.mock('@/hooks/useStore', () => ({ useStore: () => ({ run_panel: {} }) }));
jest.mock('@/services/hedging-tick-analysis', () => ({ trackStepTicks: jest.fn() }));
jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({
    api_base: {
        api: { connection: { readyState: 1 }, send: jest.fn(), onMessage: jest.fn() },
        is_running: false,
        isCurrentSocketAuthorized: true,
    },
}));

jest.setTimeout(30_000);
const send = api_base.api.send as jest.Mock;
const feed = trackStepTicks as jest.Mock;
const login = (demo: boolean) => {
    authData$.next({ loginid: demo ? 'VRTC1' : 'CR1', currency: 'USD', balance: 50, is_virtual: Number(demo) });
    isAuthorized$.next(true);
};
// The app shares one session across remounts and rejects previously observed epochs.
let now = 1800000000;
async function emit(delta: number, lastPrice?: number) {
    await act(async () => {
        jest.setSystemTime((now + delta) * 1000);
        feed.mock.calls[feed.mock.calls.length - 1][1](
            Array.from({ length: 16 }, (_, i) => ({
                epoch: now + delta - 15 + i,
                quote: i === 15 && lastPrice !== undefined ? lastPrice : 100 + (i + delta) / 10,
            }))
        );
        await jest.advanceTimersByTimeAsync(0);
    });
}

beforeEach(() => {
    now += 60;
    jest.useFakeTimers({ now: now * 1000 });
    login(true);
    feed.mockReset().mockReturnValue(jest.fn());
    send.mockReset().mockImplementation(async request => {
        if (request.time) return { time: now };
        if (request.proposal) return { proposal: { id: 'test-quote', ask_price: 1, payout: 1.95 } };
        if (request.buy) return { buy: { contract_id: 123 } };
        if (request.proposal_open_contract)
            return {
                proposal_open_contract: {
                    contract_id: 123,
                    is_sold: true,
                    entry_tick: 102,
                    exit_tick: 102.1,
                    profit: 0.95,
                },
            };
        throw Error('Unexpected request');
    });
});
afterEach(() => {
    cleanup();
    stepFlowSession.stop();
    stepFlowSession.clear();
    jest.useRealTimers();
});

it('runs a demo signal through quote, submission, stop and final settlement without resuming', async () => {
    render(<StepFlow />);
    const start = screen.getByRole('button', { name: 'Start demo trading' });
    expect(start).toBeDisabled();
    await emit(0);
    fireEvent.click(start);
    expect(screen.getByLabelText('Market')).toBeDisabled();
    await emit(1);
    expect(screen.getByText('123')).toBeInTheDocument();
    expect(screen.getByText('-1.00')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop trading' }));
    expect(screen.getByText('Awaiting settlement')).toBeDisabled();
    await emit(2);
    await act(async () => {
        await jest.advanceTimersByTimeAsync(2600);
    });
    expect(screen.getByText('Won')).toBeInTheDocument();
    expect(screen.getByText('Highest stake').nextElementSibling).toHaveTextContent('1.00');
    expect(screen.getByText('Most consecutive wins').nextElementSibling).toHaveTextContent('1');
    expect(screen.getByText('102.1')).toBeInTheDocument();
    expect(send.mock.calls.filter(([request]) => request.buy)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(screen.getByText('Highest stake').nextElementSibling).toHaveTextContent('—');
    expect(screen.getByText('Most consecutive wins').nextElementSibling).toHaveTextContent('0');
    expect(screen.queryByText('123')).toBeNull();
});

it('shows the provisional increase from a live loss and applies a corrected win only once', async () => {
    render(<StepFlow />);
    const multiplier = screen.getByLabelText('Martingale multiplier');
    const next = screen.getByRole('status', { name: 'Next stake' });
    expect(multiplier).toHaveValue(2.1);
    expect(next).toHaveTextContent('1.00 USD');
    await emit(0);
    fireEvent.click(screen.getByRole('button', { name: 'Start demo trading' }));
    expect(multiplier).toBeDisabled();
    await emit(1);
    await emit(2);
    expect(next).toHaveTextContent('Awaiting outcome');
    // Rise entered at 101.7 on the tick after the signal. The next tick is lower.
    await emit(3, 101.6);
    expect(next).toHaveTextContent('2.10 USD');
    expect(next).toHaveTextContent('Level 1 · Estimated');
    expect(screen.getByText('Estimated loss')).toBeInTheDocument();
    expect(screen.getByText('0 / 0')).toBeInTheDocument();
    await act(async () => {
        await jest.advanceTimersByTimeAsync(2600);
    });
    expect(screen.getByText('Won')).toBeInTheDocument();
    expect(next).toHaveTextContent('1.00 USD');
    expect(next).toHaveTextContent('Level 0');
    expect(next).not.toHaveTextContent('Estimated');
    expect(screen.queryByText('Estimated loss')).toBeNull();
    expect(screen.getByText('1 / 0')).toBeInTheDocument();
    expect(send.mock.calls.filter(([request]) => request.buy)).toHaveLength(1);
});

it('accepts two-decimal multipliers and lets the user keep a fixed stake at 1×', async () => {
    render(<StepFlow />);
    const multiplier = screen.getByLabelText('Martingale multiplier');
    const next = screen.getByRole('status', { name: 'Next stake' });
    fireEvent.change(screen.getByLabelText('Base stake'), { target: { value: '1.25' } });
    expect(next).toHaveTextContent('1.25 USD');
    for (const value of ['0.99', '2.111']) {
        fireEvent.change(multiplier, { target: { value } });
        expect(multiplier).toBeInvalid();
    }
    fireEvent.change(multiplier, { target: { value: '2.25' } });
    expect(multiplier).toBeValid();
    fireEvent.change(multiplier, { target: { value: '1' } });
    expect(next).toHaveTextContent('Fixed stake');
    await emit(0);
    fireEvent.click(screen.getByRole('button', { name: 'Start demo trading' }));
    expect(stepFlowSession.getSnapshot().settings).toMatchObject({ multiplier: 1, stake: 1.25 });
});

it('requires real-account consent each time and rejects a loss limit below stake', async () => {
    login(false);
    render(<StepFlow />);
    await emit(0);
    const start = screen.getByRole('button', { name: 'Start real trading' });
    expect(start).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('Stop loss'), { target: { value: '0.5' } });
    fireEvent.click(start);
    expect(screen.getByRole('alert')).toHaveTextContent('loss limit');
    fireEvent.change(screen.getByLabelText('Stop loss'), { target: { value: '5' } });
    fireEvent.click(start);
    fireEvent.click(screen.getByRole('button', { name: 'Stop trading' }));
    expect(screen.getByRole('button', { name: 'Start real trading' })).toBeDisabled();
    expect(send.mock.calls.some(([request]) => request.buy)).toBe(false);
});
