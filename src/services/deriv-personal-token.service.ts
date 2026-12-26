import { forgetDevice } from './remembered-login';
import { DerivWSAccountsService, type DerivAccount } from './derivws-accounts.service';

const TOKEN_KEY = 'deriv_personal_access_token';

export const getPersonalToken = () => sessionStorage.getItem(TOKEN_KEY);
export const clearPersonalToken = () => {
    sessionStorage.removeItem(TOKEN_KEY);
    forgetDevice();
};
export const storePersonalToken = (token: string) => sessionStorage.setItem(TOKEN_KEY, token);
export const getPersonalTokenAccount = () => {
    const accounts = DerivWSAccountsService.getStoredAccounts();
    const selected = localStorage.getItem('active_loginid');
    return selected ? accounts?.find(item => item.account_id === selected && item.status === 'active')
        : accounts?.length === 1 ? accounts[0] : undefined;
};

export async function getPersonalTokenAccounts(token: string): Promise<DerivAccount[]> {
    const { data } = await DerivWSAccountsService.requestWithPersonalToken<{ data: DerivAccount[] }>(
        'accounts',
        token,
        'GET'
    );
    if (!Array.isArray(data)) throw new Error('PAT_INVALID_RESPONSE');
    return data.filter(
        account =>
            typeof account?.account_id === 'string' &&
            account.account_id.length > 0 &&
            account.status === 'active' &&
            (account.account_type === 'real' || account.account_type === 'demo')
    );
}

export async function getPersonalTokenSocketURL(token: string): Promise<string> {
    const account = getPersonalTokenAccount();
    if (!account) throw new Error('PAT_ACCOUNT_UNAVAILABLE');

    // Older saved sessions retained only the selected account. Restore the other
    // choices without changing the account used for this connection.
    if (DerivWSAccountsService.getStoredAccounts()?.length === 1 && getPersonalToken() === token) {
        const available = await getPersonalTokenAccounts(token).catch(() => []);
        if (getPersonalToken() === token && available.some(item => item.account_id === account.account_id)) {
            DerivWSAccountsService.storeAccounts(available);
        }
    }

    const { data } = await DerivWSAccountsService.requestWithPersonalToken<{ data: { url: string } }>(
        `accounts/${encodeURIComponent(account.account_id)}/otp`,
        token,
        'POST'
    );
    const url = new URL(data.url);
    if (!DerivWSAccountsService.isOptionsSocket(url, account.account_type)) {
        throw new Error('PAT_INVALID_SOCKET');
    }
    return url.href;
}
