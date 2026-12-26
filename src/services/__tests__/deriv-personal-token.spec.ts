import { getPersonalTokenAccounts, getPersonalTokenSocketURL } from '../deriv-personal-token.service';
import { DerivWSAccountsService } from '../derivws-accounts.service';

jest.mock('@/components/shared', () => ({ isProduction: () => true }));

const account = {
    account_id: 'OPT123',
    account_type: 'real' as const,
    status: 'active',
    currency: 'USD',
    balance: '25',
    group: 'row',
};

describe('Deriv personal token login', () => {
    const request = jest.spyOn(DerivWSAccountsService, 'requestWithPersonalToken');

    afterEach(() => {
        localStorage.removeItem('active_loginid');
        sessionStorage.clear();
        request.mockReset();
    });

    it('uses the selected demo account among multiple authorized accounts', async () => {
        const demo = { ...account, account_id: 'DOT123', account_type: 'demo' as const };
        DerivWSAccountsService.storeAccounts([account, demo]);
        localStorage.setItem('active_loginid', 'DOT123');
        request.mockResolvedValue({ data: { url: 'wss://api.derivws.com/trading/v1/options/ws/demo?otp=test' } });
        await getPersonalTokenSocketURL('test-token');
        expect(request).toHaveBeenCalledWith('accounts/DOT123/otp', 'test-token', 'POST');
        localStorage.setItem('active_loginid', 'UNKNOWN');
        await expect(getPersonalTokenSocketURL('test-token')).rejects.toThrow('PAT_ACCOUNT_UNAVAILABLE');
    });

    it.each([true, false])('accepts an empty reset response and sends the correct headers (PAT=%s)', async personal => {
        const previous = global.fetch;
        const appId = process.env.NEXT_PUBLIC_DERIV_PAT_APP_ID;
        const send = jest.fn().mockResolvedValue({ ok: true });
        global.fetch = send;
        process.env.NEXT_PUBLIC_DERIV_PAT_APP_ID = 'test-app';
        try {
            DerivWSAccountsService.storeAccounts([{ ...account, account_id: 'DOT123', account_type: 'demo' }]);
            localStorage.setItem('active_loginid', 'DOT123');
            await DerivWSAccountsService.resetDemoBalance('DOT123', 'test', personal);
            expect(send).toHaveBeenCalledTimes(1);
            expect(send.mock.calls[0][0].pathname).toBe('/trading/v1/options/accounts/DOT123/reset-demo-balance');
            expect(send.mock.calls[0][1].method).toBe('POST');
            expect(send.mock.calls[0][1].headers['Deriv-App-ID']).toBe(personal ? 'test-app' : undefined);
        } finally {
            global.fetch = previous;
            if (appId === undefined) delete process.env.NEXT_PUBLIC_DERIV_PAT_APP_ID;
            else process.env.NEXT_PUBLIC_DERIV_PAT_APP_ID = appId;
        }
    });

    it('rejects a real account reset before sending a request', async () => {
        DerivWSAccountsService.storeAccounts([account]);
        localStorage.setItem('active_loginid', account.account_id);
        await expect(DerivWSAccountsService.resetDemoBalance(account.account_id, 'test', false)).rejects.toThrow('DEMO_REQUIRED');
    });

    it('offers only active Options accounts returned for the supplied token', async () => {
        request.mockResolvedValue({ data: [account, { ...account, account_id: 'OPT456', status: 'disabled' }] });

        await expect(getPersonalTokenAccounts('test-token')).resolves.toEqual([account]);
        expect(request).toHaveBeenCalledWith('accounts', 'test-token', 'GET');
        expect(DerivWSAccountsService.getStoredAccounts()).toBeNull();
    });

    it('requests an OTP for the selected real account', async () => {
        DerivWSAccountsService.storeAccounts([account]);
        const url = 'wss://api.derivws.com/trading/v1/options/ws/real?otp=test-otp';
        request.mockResolvedValue({ data: { url } });

        await expect(getPersonalTokenSocketURL('test-token')).resolves.toBe(url);
        expect(request).toHaveBeenCalledWith('accounts/OPT123/otp', 'test-token', 'POST');
    });

    it.each([
        'wss://api.derivws.com/trading/v1/options/ws/demo?otp=test-otp',
        'wss://other.invalid/trading/v1/options/ws/real?otp=test-otp',
        'wss://api.derivws.com/trading/v1/options/ws/real',
    ])('rejects an invalid real-account WebSocket URL %s', async url => {
        DerivWSAccountsService.storeAccounts([account]);
        request.mockResolvedValue({ data: { url } });
        await expect(getPersonalTokenSocketURL('test-token')).rejects.toThrow('PAT_INVALID_SOCKET');
    });
});
