import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { filter, firstValueFrom, timeout } from 'rxjs';
import { localize } from '@deriv-com/translations';
import Button from '@/components/shared_ui/button';
import { clearAuthInfo } from '@/external/deriv-core';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$, setIsAuthorizing } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import {
    clearPersonalToken,
    getPersonalTokenAccounts,
    storePersonalToken,
} from '@/services/deriv-personal-token.service';
import { DerivWSAccountsService, type DerivAccount } from '@/services/derivws-accounts.service';
import { forgetDevice, rememberDevice } from '@/services/remembered-login';

function getErrorMessage(error: unknown) {
    switch (error instanceof Error ? error.message : '') {
        case 'PAT_HTTP_401':
            return localize('Deriv rejected the token. Check that it is valid for this app and try again.');
        case 'PAT_HTTP_403':
            return localize('Deriv denied access. Check that your token has Trade permission.');
        case 'PAT_HTTP_429':
            return localize('Deriv is receiving too many requests. Wait a moment and try again.');
        case 'PAT_NO_ACCOUNTS':
            return localize('No active Deriv Options accounts are available for this token.');
        default:
            return localize('Could not connect to Deriv. Try again in a moment.');
    }
}

export default function ApiLogin({ dialogRef }: { dialogRef: RefObject<HTMLDialogElement | null> }) {
    const [accounts, setAccounts] = useState<DerivAccount[]>([]);
    const [selectedId, setSelectedId] = useState('');
    const [error, setError] = useState('');
    const [isBusy, setIsBusy] = useState(false);
    const [remember, setRemember] = useState(true);
    const credential = useRef('');
    const configured = Boolean(process.env.NEXT_PUBLIC_DERIV_PAT_APP_ID?.trim());

    const reset = () => {
        credential.current = '';
        setAccounts([]);
        setSelectedId('');
        setError('');
        setIsBusy(false);
    };

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!configured || isBusy) return;

        const input = event.currentTarget.elements.namedItem('deriv-token') as HTMLInputElement | null;
        const selected = accounts.find(account => account.account_id === selectedId);
        setError('');
        setIsBusy(true);
        let startingSession = false;
        try {
            if (input) {
                const token = input.value.trim();
                if (!token || /\s/.test(token)) {
                    setError(localize('Enter a valid Deriv Personal Access Token.'));
                    return;
                }
                const available = await getPersonalTokenAccounts(token);
                if (!available.length) throw new Error('PAT_NO_ACCOUNTS');
                credential.current = token;
                setAccounts(available);
                return;
            }
            if (!selected || !credential.current) return;

            startingSession = true;
            clearAuthInfo();
            storePersonalToken(credential.current);
            DerivWSAccountsService.storeAccounts(accounts);
            localStorage.setItem('active_loginid', selected.account_id);
            localStorage.setItem('account_type', selected.account_type);
            await api_base.init(true);
            await firstValueFrom(authData$.pipe(filter(data => data?.loginid === selected.account_id), timeout(15_000)));
            if (remember) {
                try {
                    await rememberDevice(credential.current, selected, accounts);
                } catch {
                    window.alert(localize('Signed in for this tab only. Your browser could not save the session.'));
                }
            } else forgetDevice();
            dialogRef.current?.close();
        } catch (failure) {
            if (startingSession) {
                clearPersonalToken();
                DerivWSAccountsService.clearStoredAccounts();
                localStorage.removeItem('active_loginid');
                localStorage.removeItem('account_type');
                setIsAuthorizing(false);
                void api_base.init(true).catch(() => undefined);
            }
            setError(getErrorMessage(failure));
        } finally {
            setIsBusy(false);
        }
    }

    return (
        <dialog
            id='api-login-dialog'
            ref={dialogRef}
            className='api-login'
            aria-labelledby='api-login-title'
            onClose={reset}
            onCancel={event => {
                if (isBusy) event.preventDefault();
            }}
        >
            <h2 id='api-login-title'>{localize('API Login')}</h2>
            {!configured ? (
                <p>{localize('API Login is unavailable until this site is configured with a Deriv PAT application ID.')}</p>
            ) : (
                <form onSubmit={submit} aria-busy={isBusy}>
                    {accounts.length === 0 ? (
                        <>
                            <p id='api-login-hint'>
                                {localize('Enter a Deriv Personal Access Token with Trade permission. On another device, use Log in to verify your Deriv email or enter your token here.')}
                            </p>
                            <label htmlFor='api-login-token'>{localize('Personal Access Token')}</label>
                            <input
                                id='api-login-token'
                                name='deriv-token'
                                type='password'
                                required
                                maxLength={4096}
                                autoComplete='off'
                                spellCheck={false}
                                autoFocus
                                readOnly={isBusy}
                                aria-invalid={Boolean(error)}
                                aria-describedby={error ? 'api-login-hint api-login-error' : 'api-login-hint'}
                            />
                        </>
                    ) : (
                        <>
                            <label htmlFor='api-login-account'>{localize('Options account')}</label>
                            <select
                                id='api-login-account'
                                autoFocus
                                required
                                value={selectedId}
                                onChange={event => setSelectedId(event.target.value)}
                                disabled={isBusy}
                            >
                                <option value=''>{localize('Choose an account')}</option>
                                {accounts.map(account => (
                                    <option key={account.account_id} value={account.account_id}>
                                        {account.account_type === 'real' ? localize('Real money') : localize('Demo')}
                                        {' · '}{account.account_id}{' · '}{account.currency}
                                    </option>
                                ))}
                            </select>
                            {accounts.some(account => account.account_id === selectedId && account.account_type === 'real') && (
                                <p>{localize('Strategies you run on this account can place trades using real funds.')}</p>
                            )}
                        </>
                    )}
                    <label className='api-login__remember'>
                        <input type='checkbox' checked={remember} disabled={isBusy}
                            onChange={event => setRemember(event.target.checked)} />
                        {localize('Keep me signed in on this trusted device')}
                    </label>
                    {error && <p id='api-login-error' className='api-login__error' role='alert'>{error}</p>}
                    <div className='api-login__actions'>
                        <Button
                            type='button'
                            secondary
                            disabled={isBusy}
                            onClick={accounts.length ? reset : () => dialogRef.current?.close()}
                        >
                            {accounts.length ? localize('Back') : localize('Cancel')}
                        </Button>
                        <Button type='submit' primary disabled={isBusy || (accounts.length > 0 && !selectedId)}>
                            {isBusy ? localize('Connecting…') : accounts.length ? localize('Connect account') : localize('Continue')}
                        </Button>
                    </div>
                </form>
            )}
            {!configured && (
                <div className='api-login__actions'>
                    <Button secondary onClick={() => dialogRef.current?.close()}>{localize('Close')}</Button>
                </div>
            )}
        </dialog>
    );
}
