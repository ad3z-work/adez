import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { addComma, getCurrencyDisplayCode, getDecimalPlaces } from '@/components/shared';
import Text from '@/components/shared_ui/text';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { isAiRunActive } from '@/services/ai-run-lock';
import { isDemoAccount } from '@/utils/account-helpers';
import { Localize } from '@deriv-com/translations';
import { TAccountSwitcher } from './common/types';
import AccountInfoWrapper from './account-info-wrapper';
import './account-switcher.scss';

const AccountSwitcher = observer(({ activeAccount }: TAccountSwitcher) => {
    const [isOpen, setIsOpen] = useState(false);
    const [resetting, setResetting] = useState(false);
    const [notice, setNotice] = useState('');
    const wrapperRef = useRef<HTMLDivElement>(null);
    const { accountList, activeLoginid } = useApiBase();
    const { client, run_panel } = useStore() ?? {};

    const is_bot_running = run_panel?.is_running || run_panel?.has_open_contract || api_base.is_running;
    const [linked, setLinked] = useState<typeof accountList>();
    const [status, setStatus] = useState('');

    useEffect(() => {
        if (!isOpen || !activeLoginid) return;
        let cancelled = false;
        const refresh = async () => {
            setStatus('Checking linked accounts…');
            const { getPersonalToken, getPersonalTokenAccounts } = await import('@/services/deriv-personal-token.service');
            const { DerivWSAccountsService } = await import('@/services/derivws-accounts.service');
            const personal = getPersonalToken();
            const auth = personal ? null : await import('@/external/deriv-core');
            const token = personal || auth?.getAuthInfo()?.access_token;
            if (!token) throw new Error();
            const accounts = personal
                ? await getPersonalTokenAccounts(token)
                : await DerivWSAccountsService.readAccounts(token);
            if (cancelled || personal !== getPersonalToken() ||
                (!personal && auth?.getAuthInfo()?.access_token !== token)) return;
            const available = accounts.filter(a => a.account_id && (!a.status || a.status === 'active') &&
                (a.account_type === 'real' || a.account_type === 'demo'));
            if (!available.some(a => a.account_id === activeLoginid)) throw new Error();
            DerivWSAccountsService.storeAccounts(available);
            setLinked(available.map(a => ({
                loginid: a.account_id,
                currency: a.currency,
                balance: Number(a.balance),
                is_virtual: a.account_type === 'demo' ? 1 : 0,
            })));
            setStatus('');
        };
        refresh().catch(() => {
            if (!cancelled) setStatus('Could not refresh accounts. Reopen to retry.');
        });
        return () => { cancelled = true; };
    }, [activeLoginid, isOpen]);

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setIsOpen(false);
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, []);

    const toggleDropdown = useCallback(() => {
        if (is_bot_running) return;
        setNotice('');
        setIsOpen(prev => !prev);
    }, [is_bot_running]);

    const handleAccountSelect = useCallback(
        (loginid: string) => {
            if (resetting || is_bot_running || isAiRunActive()) {
                setNotice('Wait for trading or balance updates to finish.');
                return;
            }
            setNotice('');
            localStorage.setItem('active_loginid', loginid);
            client?.checkAndRegenerateWebSocket();
            setIsOpen(false);
        },
        [client, resetting, is_bot_running]
    );

    const formattedAccounts = useMemo(() => {
        return (linked?.some(a => a.loginid === activeLoginid) ? linked : accountList ?? [])
            .map(account => ({
                loginid: account.loginid,
                currency: account.currency,
                balance: addComma(Number(account.balance ?? 0).toFixed(getDecimalPlaces(account.currency))),
                isVirtual: account.is_virtual == null ? isDemoAccount(account.loginid) : Boolean(account.is_virtual),
                isActive: account.loginid === activeLoginid,
            }))
            .sort((a, b) => (a.isActive ? -1 : b.isActive ? 1 : 0));
    }, [accountList, activeLoginid, linked]);

    if (!activeAccount) return null;

    const { currency, isVirtual, balance } = activeAccount;
    const showChevron = !is_bot_running;

    async function resetBalance() {
        if (!isVirtual || !activeLoginid || resetting) return;
        if (is_bot_running || isAiRunActive()) {
            setNotice('Stop trading before resetting your demo balance.');
            return;
        }
        setResetting(true);
        setNotice('');
        try {
            const { getPersonalToken } = await import('@/services/deriv-personal-token.service');
            const { DerivWSAccountsService } = await import('@/services/derivws-accounts.service');
            const { getAuthInfo } = await import('@/external/deriv-core');
            const personal = getPersonalToken();
            const token = personal || getAuthInfo()?.access_token;
            if (!token || isAiRunActive() || api_base.is_running) throw new Error();
            await DerivWSAccountsService.resetDemoBalance(activeLoginid, token, Boolean(personal));
            setNotice('Demo balance reset.');
            if (localStorage.getItem('active_loginid') === activeLoginid) {
                await api_base.api.balance().then(({ balance }) => {
                    if (balance?.loginid === activeLoginid && localStorage.getItem('active_loginid') === activeLoginid) {
                        client?.setBalance(String(balance.balance));
                    }
                }).catch(() => setNotice('Reset complete. Waiting for the balance update.'));
            }
        } catch (error) {
            setNotice(error instanceof Error && error.message === 'RESET_403'
                ? 'Deriv denied the reset. Check account permissions.'
                : 'Could not confirm the reset. Check your demo balance before retrying.');
        } finally {
            setResetting(false);
        }
    }

    return (
        <div className='acc-info__wrapper' ref={wrapperRef}>
            <AccountInfoWrapper>
                <div
                    data-testid='dt_acc_info'
                    id='dt_core_account-info_acc-info'
                    role={showChevron ? 'button' : undefined}
                    tabIndex={showChevron ? 0 : -1}
                    aria-expanded={showChevron ? isOpen : undefined}
                    aria-haspopup={showChevron ? 'listbox' : undefined}
                    className={classNames('acc-info', {
                        'acc-info--is-virtual': isVirtual,
                        'acc-info--interactive': showChevron,
                    })}
                    onClick={toggleDropdown}
                    onKeyDown={e => {
                        if (showChevron && (e.key === 'Enter' || e.key === ' ')) {
                            e.preventDefault();
                            toggleDropdown();
                        }
                    }}
                >
                    <span className='acc-info__id' aria-hidden='true'></span>
                    <div className='acc-info__content'>
                        <div className='acc-info__account-type-header'>
                            <Text as='p' size='xs' className='acc-info__account-type'>
                                {isVirtual ? (
                                    <Localize i18n_default_text='Demo account' />
                                ) : (
                                    <Localize i18n_default_text='Real account' />
                                )}
                            </Text>
                            {showChevron && (
                                <span
                                    className={classNames('acc-info__select-arrow', {
                                        'acc-info__select-arrow--invert': isOpen,
                                    })}
                                >
                                    <svg width='12' height='12' viewBox='0 0 12 12' fill='none'>
                                        <path
                                            d='M2 4L6 8L10 4'
                                            stroke='currentColor'
                                            strokeWidth='1.5'
                                            strokeLinecap='round'
                                            strokeLinejoin='round'
                                        />
                                    </svg>
                                </span>
                            )}
                        </div>
                        {(typeof balance !== 'undefined' || !currency) && (
                            <div className='acc-info__balance-section'>
                                <p
                                    data-testid='dt_balance'
                                    className={classNames('acc-info__balance', {
                                        'acc-info__balance--no-currency': !currency && !isVirtual,
                                    })}
                                >
                                    {!currency ? (
                                        <Localize i18n_default_text='No currency assigned' />
                                    ) : (
                                        `${balance} ${getCurrencyDisplayCode(currency)}`
                                    )}
                                </p>
                            </div>
                        )}
                    </div>
                </div>
            </AccountInfoWrapper>
            {isOpen && (
                <div className='acc-dropdown'>
                    <div role='listbox' aria-label='Switch trading account'>
                    {formattedAccounts.map(account => (
                        <div
                            key={account.loginid}
                            role='option'
                            aria-selected={account.isActive}
                            tabIndex={0}
                            className={classNames('acc-dropdown__account', {
                                'acc-dropdown__account--selected': account.isActive,
                                'acc-dropdown__account--virtual': account.isVirtual,
                            })}
                            onClick={() => !account.isActive && handleAccountSelect(account.loginid)}
                            onKeyDown={e => {
                                if (!account.isActive && (e.key === 'Enter' || e.key === ' ')) {
                                    e.preventDefault();
                                    handleAccountSelect(account.loginid);
                                }
                            }}
                        >
                            <Text
                                size='xxxs'
                                className={classNames('acc-dropdown__account-type', {
                                    'acc-dropdown__account-type--virtual': account.isVirtual,
                                })}
                            >
                                {account.isActive && '✓ '}
                                {account.isVirtual ? (
                                    <Localize i18n_default_text='Demo account' />
                                ) : (
                                    <Localize i18n_default_text='Real account' />
                                )}
                            </Text>
                            <Text size='xs' weight='bold' className='acc-dropdown__balance'>
                                {account.loginid} ·{' '}
                                {account.currency ? (
                                    `${account.balance} ${getCurrencyDisplayCode(account.currency)}`
                                ) : (
                                    <Localize i18n_default_text='No currency assigned' />
                                )}
                            </Text>
                        </div>
                    ))}
                    {['Demo', 'Real'].map(label => !formattedAccounts.some(a => a.isVirtual === (label === 'Demo')) && (
                        <div key={label} role='option' aria-disabled='true' aria-selected='false' className='acc-dropdown__notice'>
                            <strong>{label} account</strong>
                            <br />
                            {status || 'Unavailable with this Deriv login'}
                        </div>
                    ))}
                    </div>
                    {isVirtual && (
                        <button type='button' className='acc-dropdown__reset' disabled={resetting} onClick={resetBalance}>
                            {resetting ? 'Resetting…' : 'Reset demo balance'}
                        </button>
                    )}
                    {notice && <p role='status' className='acc-dropdown__notice'>{notice}</p>}
                </div>
            )}
        </div>
    );
});

export default AccountSwitcher;
