import { type FormEvent, useMemo, useState, useSyncExternalStore } from 'react';
import { observer } from 'mobx-react-lite';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { compareVolatility } from '@/services/alternating';
import {
    alternatingSession,
    consecutiveSession,
    initialDigitEntryState,
    subscribeToDigitEntry,
} from '@/services/digit-entry.service';
import { DEFAULT_PARITY_STREAK } from '@/services/digit-entry-rules';
import { localize } from '@deriv-com/translations';
import TradeHistory from '../digit-entry/trade-history';
import { useVolatilityMarkets } from '../digit-entry/use-volatility-markets';
import { Icon } from './icons';
import MarketPicker from './market-picker';
import Scanner from './scanner';
import { SessionDetails, SessionSummary } from './session';
import Settings from './settings';
import { choiceFor, strategyFor } from './strategy';
import '../digit-entry/digit-entry.scss';
import './consecutive.scss';
import './_controls.scss';
import './_responsive.scss';

const Consecutive = observer(({ alternating = false }: { alternating?: boolean }) => {
    const session = alternating ? alternatingSession : consecutiveSession;
    const { run_panel } = useStore();
    const { authData, isAuthorized } = useApiBase();
    const { markets, marketError, retryMarkets } = useVolatilityMarkets();
    const state = useSyncExternalStore(subscribeToDigitEntry, session.getSnapshot);
    const { running, stopping, settings } = state;
    const [strategy, setStrategy] = useState<ReturnType<typeof strategyFor>>(() => ({
        ...strategyFor(
            choiceFor(settings),
            settings?.streakLength ?? DEFAULT_PARITY_STREAK,
            Boolean(settings?.reverseStreak)
        ),
        skipStreak: settings?.skipStreak,
        randomMarkets: settings?.randomMarkets,
    }));
    const [selected, setSelected] = useState<readonly string[] | null>(settings?.symbols ?? null);
    const [history, setHistory] = useState(false);
    const [editing, setEditing] = useState(false);
    const [error, setError] = useState('');
    const authorized = isAuthorized && Boolean(authData?.loginid && authData?.currency);
    const account = authorized ? authData.loginid : '';
    const current = authorized && state.account === account ? state : initialDigitEntryState;
    const builder = run_panel.is_running || run_panel.has_open_contract;
    const selectedMarkets = useMemo(() => {
        if (!running) {
            const list = markets.filter(({ symbol }) => !selected || selected.includes(symbol));
            return alternating ? list.sort((a, b) => compareVolatility(a.symbol, b.symbol)) : list;
        }
        // A running session must remain visible if the separate market list request fails.
        return settings.symbols.map(
            symbol => markets.find(market => market.symbol === symbol) ?? { symbol, name: symbol }
        );
    }, [alternating, markets, running, selected, settings]);
    const symbols = useMemo(() => selectedMarkets.map(market => market.symbol), [selectedMarkets]);
    const showStatus = running || current.account;
    const busy = running && (!authorized || account !== state.account);

    function start(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!authorized || builder || running || stopping || state.openOrders || !symbols.length) return;
        const data = new FormData(event.currentTarget);
        setError('');
        try {
            session.start(
                {
                    ...strategy,
                    consecutive: true,
                    ...(data.get('streakEntry') === 'recover' ? { streakEntry: 'recover' as const } :
                        data.get('streakEntry') === 'single' ? { streakEntry: 'single' as const } : {}),
                    ...(alternating && {
                        fastExecution: data.get('execution') === 'fast',
                        rotateAfterLosses: Number(data.get('rotation') === 'custom' ? data.get('rotationCount') : data.get('rotation')),
                    }),
                    symbols,
                    entry: 0,
                    stake: Number(data.get('stake')),
                    takeProfit: Number(data.get('takeProfit')),
                    stopLoss: Number(data.get('stopLoss')),
                    multiplier: Number(data.get('multiplier') ?? settings?.multiplier ?? 2.1),
                    after: Number(data.get('after') ?? 1),
                },
                account,
                authData.currency
            );
            setEditing(false);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : localize('Unable to start trading.'));
        }
    }

    function login() {
        const dialog = document.getElementById('api-login-dialog');
        if (dialog instanceof HTMLDialogElement) dialog.showModal();
        else setError(localize('Use Log in in the account menu to connect to Deriv.'));
    }

    function showSettings(open: boolean) {
        setEditing(open);
        if (!open) setHistory(false);
        document.getElementById('cs-top')?.scrollIntoView({ block: 'start' });
    }

    return (
        <section className='cs' aria-labelledby='cs-title'>
            <div id='cs-top' />
            <header className='cs-header'>
                <div className='cs-heading'>
                    <span className='cs-brand'>
                        <Icon name='scanner' size={25} />
                    </span>
                    <h1 id='cs-title'>{alternating ? localize('Alternating') : localize('Consecutive')}</h1>
                    <span className='cs-bot-state' data-running={running && !stopping && !busy}>
                        <i />
                        {stopping
                            ? localize('Stopped · settling')
                            : busy
                              ? localize('Paused')
                              : running
                                ? localize('Bot running')
                                : localize('Bot idle')}
                    </span>
                </div>
                <div className='cs-actions'>
                    {authorized && (
                        <span className='cs-account'>
                            {authData.is_virtual ? localize('Demo') : localize('Real money')} · {account}
                        </span>
                    )}
                    <button
                        type='button'
                        className='cs-button cs-mobile'
                        aria-expanded={editing}
                        aria-controls='cs-settings'
                        onClick={() => showSettings(!editing)}
                    >
                        <Icon name={editing ? 'scanner' : 'settings'} size={16} />
                        {editing ? localize('Scanner') : localize('Settings')}
                    </button>
                    {running ? (
                        <button key='stop' type='button' className='cs-button cs-stop' onClick={event => {
                            event.preventDefault();
                            session.stop();
                        }}>
                            <Icon name='stop' size={16} />
                            {localize('Stop bot')}
                        </button>
                    ) : authorized ? (
                        <button
                            key='start'
                            type='submit'
                            form='cs-settings'
                            className='cs-button cs-primary'
                            disabled={builder || stopping || Boolean(state.openOrders) || !symbols.length}
                        >
                            <Icon name='play' size={16} />
                            {localize('Start bot')}
                        </button>
                    ) : (
                        <button type='button' className='cs-button cs-primary' aria-haspopup='dialog' onClick={login}>
                            {localize('Connect account')}
                            <Icon name='arrow' size={17} />
                        </button>
                    )}
                </div>
            </header>
            {error && (
                <p className='cs-alert' role='alert'>
                    {error}
                </p>
            )}
            {builder && !running && (
                <p className='cs-alert'>{localize('Stop Bot Builder before starting this bot.')}</p>
            )}
            {alternating && (
                <p className='cs-status' role='status'>
                    {symbols.length < 2 ? localize('Select at least two markets to rotate.')
                        : running ? <>
                            <strong>{selectedMarkets.find(m => m.symbol === state.activeMarket)?.name}</strong>
                            {settings.randomMarkets ? localize(' · Next market drawn at switch')
                                : ' → ' + selectedMarkets[(symbols.indexOf(state.activeMarket) + 1) % symbols.length]?.name}
                            {Boolean(settings.rotateAfterLosses) && <> · {state.rotationLosses}/{settings.rotateAfterLosses} losses</>}
                            {Boolean(state.openOrders) && (settings.fastExecution
                                ? localize(' · Fast execution · Orders pending') : localize(' · Waiting for settlement'))}
                        </> : strategy.randomMarkets
                            ? localize('Random start. Each switch draws a different selected market.')
                            : localize('Markets rotate from lowest to highest volatility, then repeat.')}
                </p>
            )}
            {showStatus && (
                <p className='cs-status' role='status'>
                    {busy ? localize('Waiting for the original trading account to reconnect.') : state.status}
                </p>
            )}
            <SessionSummary state={current} currency={authorized ? authData.currency : undefined} />
            <div className='cs-workspace'>
                <div className='cs-panel cs-main'>
                    <header className='cs-panel-title cs-toolbar'>
                        <nav aria-label={alternating ? localize('Alternating views') : localize('Consecutive views')}>
                            <button type='button' onClick={() => setHistory(false)} aria-pressed={!history}>
                                <Icon name='activity' />
                                {localize('Live scanner')}
                            </button>
                            <button type='button' onClick={() => setHistory(true)} aria-pressed={history}>
                                <Icon name='history' />
                                {localize('Trades')}
                                {current.history.length > 0 && <span>{current.history.length}</span>}
                            </button>
                        </nav>
                        <MarketPicker
                            markets={markets}
                            selected={symbols}
                            disabled={running}
                            onApply={selection => {
                                setSelected(selection);
                                setHistory(false);
                                setError('');
                            }}
                        />
                    </header>
                    <div hidden={history}>
                        <Scanner
                            markets={selectedMarkets}
                            symbols={symbols}
                            strategy={strategy}
                            session={state}
                            error={marketError}
                            retry={retryMarkets}
                        />
                    </div>
                    {history && (
                        <div className='cs-trades'>
                            <SessionDetails state={current} />
                            <TradeHistory history={current.history} onClear={() => session.clearHistory(account)} />
                        </div>
                    )}
                </div>
                <Settings
                    alternating={alternating}
                    strategy={strategy}
                    onStrategy={setStrategy}
                    settings={settings}
                    currency={authorized ? authData.currency : undefined}
                    open={editing}
                    running={running}
                    onClose={() => showSettings(false)}
                    onInvalid={() => setEditing(true)}
                    onSubmit={start}
                />
            </div>
        </section>
    );
});

export default Consecutive;
