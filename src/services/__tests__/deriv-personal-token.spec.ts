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
        sessionStorage.clear();
        request.mockReset();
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
