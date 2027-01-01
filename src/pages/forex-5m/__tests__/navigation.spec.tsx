import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import Tabs from '@/components/shared_ui/tabs/tabs';
import { isAiRunActive } from '@/services/ai-run-lock';
import Forex5m from '../forex-5m';

const mockCancel = jest.fn();
const mockSend = jest.fn();
const mockSubscribe = jest.fn();
let mockBoundary: (bar: { epoch: number; open: number; close: number }, last: number, tick: number, start: number) => void;
const mockWatch = jest.fn((_symbol, draw, boundary) => {
    mockBoundary = boundary;
    draw([{ epoch: 300, open: 100, close: 101 }], 2, 301);
    return mockCancel;
});
jest.mock('../../rise-fall/feed', () => ({ watch: (...args: [string, () => void, typeof mockBoundary]) => mockWatch(...args) }));
jest.mock('../../rise-fall/chart', () => function Chart() {
    return <div data-testid='candles' />;
});
jest.mock('../../rise-fall/trades', () => () => null);
jest.mock('@/components/shared/utils/currency/currency', () => ({ getDecimalPlaces: () => 2 }));
jest.mock('@/services/volatility-markets', () => ({}));
let mockLogin = 'demo';
let mockCurrency = 'USD';
let mockPAT = true;
let mockVerified = true;
const mockAccounts = jest.fn();
jest.mock('@/services/derivws-accounts.service', () => ({
    DerivWSAccountsService: { getStoredAccounts: () => mockAccounts() },
}));
jest.mock('@/services/deriv-personal-token.service', () => ({
    getPersonalToken: () => mockPAT ? 'test' : null,
    getPersonalTokenAccount: () => ({ account_id: 'demo' }),
}));
jest.mock('@/hooks/useApiBase', () => ({ useApiBase: () => ({
    authData: mockLogin ? { loginid: mockLogin, currency: mockCurrency, is_virtual: 1 } : null, isAuthorized: !!mockLogin,
}) }));
jest.mock('@/hooks/useStore', () => ({ useStore: () => ({ run_panel: {} }) }));
jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({
    api_base: {
        api: {
            connection: { readyState: 1 },
            send: (body: unknown) => mockSend(body),
            onMessage: () => ({ subscribe: mockSubscribe }),
        },
        get isCurrentSocketAuthorized() { return mockVerified; },
    },
}));
jest.mock('@/external/bot-skeleton/services/api/observables/connection-status-stream', () => ({
    authData$: { getValue: () => ({ loginid: 'demo', currency: 'USD' }) },
    isAuthorized$: { getValue: () => true },
}));
jest.mock('@/external/bot-skeleton/services/tradeEngine/utils/market-rotation', () => ({ getRotationOrder: () => null }));

function Navigation() {
    const [index, select] = useState(0);
    const [running, setRunning] = useState(false);
    return <Tabs active_index={index} onTabItemClick={select} retained_index={running ? 0 : undefined} top>
        <div label='Metals'><Forex5m visible={index === 0} onRunning={value => setRunning(value)} /></div>
        <div label='Other'>Another page</div>
    </Tabs>;
}

test('running Forex survives tab switches without reopening its feed and still stops manually', () => {
    render(<Navigation />);
    fireEvent.click(screen.getByText('Start demo trading'));
    expect(isAiRunActive()).toBe(true);
    expect(screen.getByText(/Follow candle color/)).toBeVisible();
    expect(screen.getByText(/a green close signals Rise and a red close signals Fall/)).toBeVisible();
    const chart = screen.getByTestId('candles');
    fireEvent.click(screen.getByRole('button', { name: 'Reload chart' }));
    expect(screen.getByTestId('candles')).not.toBe(chart);
    expect(screen.getByText('Stop trading')).toBeVisible();
    expect(mockWatch).toHaveBeenCalledTimes(1);
    expect(mockCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Other'));
    expect(screen.getByText('Another page')).toBeVisible();
    expect(screen.getByText('Stop trading')).not.toBeVisible();
    expect(mockCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Metals'));
    expect(screen.getByText('Stop trading')).toBeVisible();
    expect(mockWatch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Stop trading'));
    expect(isAiRunActive()).toBe(false);
    fireEvent.click(screen.getByText('Other'));
    expect(mockCancel).toHaveBeenCalledTimes(1);
});

test('same-account reconnect preserves the session but a different account stops it', () => {
    const view = render(<Navigation />);
    fireEvent.click(screen.getByText('Start demo trading'));
    mockLogin = '';
    view.rerender(<Navigation />);
    expect(screen.getByText(/Paused while Deriv reconnects/)).toBeVisible();
    expect(screen.getByText('Stop trading')).toBeVisible();
    mockLogin = 'demo';
    view.rerender(<Navigation />);
    expect(screen.getByText('Stop trading')).toBeVisible();
    mockLogin = 'another';
    view.rerender(<Navigation />);
    expect(isAiRunActive()).toBe(false);
    expect(screen.getByText('Start demo trading')).toBeVisible();
    mockLogin = 'demo';
});

test('a partial OAuth refresh pauses an existing run and logout releases it', () => {
    mockPAT = false;
    mockAccounts.mockReturnValue([{ account_id: 'demo', status: 'active', currency: 'USD' }]);
    const view = render(<Navigation />);
    fireEvent.click(screen.getByText('Start demo trading'));
    mockLogin = '';
    mockVerified = false;
    view.rerender(<Navigation />);
    expect(screen.getByText(/Paused while Deriv reconnects/)).toBeVisible();
    mockLogin = 'demo';
    mockCurrency = '';
    view.rerender(<Navigation />);
    expect(screen.getByText('Stop trading')).toBeVisible();
    mockCurrency = 'USD';
    view.rerender(<Navigation />);
    expect(screen.getByText(/Paused while Deriv reconnects/)).toBeVisible();
    mockVerified = true;
    view.rerender(<Navigation />);
    expect(screen.getByText('Running')).toBeVisible();
    mockAccounts.mockReturnValue(null);
    mockLogin = '';
    view.rerender(<Navigation />);
    expect(isAiRunActive()).toBe(false);
    expect(screen.getByText('Log in to trade')).toBeDisabled();
    mockPAT = true;
    mockLogin = 'demo';
});

test('a first win keeps Stop visible and immediately opens the next candle with the user’s base stake', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(599000);
    let contract = 0;
    let receive!: (event: { data: unknown }) => void;
    mockSubscribe.mockImplementation(listener => {
        receive = listener;
        return { unsubscribe: jest.fn() };
    });
    const settle = (id: number, expiry: number) => receive({ data: { proposal_open_contract: {
        contract_id: id, is_sold: 1, date_expiry: expiry, profit: '8.40',
    } } });
    mockSend.mockImplementation(async body => {
        const start = Math.floor(Date.now() / 1000);
        if (body.proposal) return { proposal: { id: body.contract_type + start, ask_price: body.amount,
            date_start: start, spot_time: start, date_expiry: start + 300 } };
        if (body.buy) return { buy: { contract_id: ++contract } };
        if (body.subscribe) return { subscription: { id: 'sale-' + contract } };
        return {};
    });
    const view = render(<Navigation />);
    try {
        fireEvent.change(screen.getByLabelText('Stake'), { target: { value: '10' } });
        fireEvent.change(screen.getByLabelText('Take profit'), { target: { value: '10000' } });
        fireEvent.change(screen.getByLabelText('Stop loss'), { target: { value: '10000000' } });
        fireEvent.click(screen.getByText('Start demo trading'));
        await act(async () => {
            jest.setSystemTime(600000);
            mockBoundary({ epoch: 300, open: 10, close: 11 }, 599, 600, 600);
        });
        expect(contract).toBe(1);
        await act(async () => {
            jest.setSystemTime(900000);
            mockBoundary({ epoch: 600, open: 11, close: 10 }, 899, 900, 900);
            settle(1, 900);
        });
        expect(mockSend.mock.calls.filter(([body]) => body.buy)).toEqual([
            [{ buy: 'CALL600', price: 10 }], [{ buy: 'PUT900', price: 10 }],
        ]);
        expect(screen.getByText(/Net P.L 8.40 · Next stake 10.00/)).toBeVisible();
        expect(screen.getByText('Running')).toBeVisible();
        fireEvent.click(screen.getByText('Stop trading'));
        await act(async () => {
            jest.setSystemTime(1200000);
            settle(2, 1200);
        });
        expect(screen.getByText('Start demo trading')).toBeVisible();
        expect(contract).toBe(2);
    } finally {
        view.unmount();
        jest.useRealTimers();
    }
});
