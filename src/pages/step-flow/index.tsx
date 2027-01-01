import { type FormEvent, memo, useEffect, useState, useSyncExternalStore } from 'react';
import { observer } from 'mobx-react-lite';
import { getDecimalPlaces } from '@/components/shared/utils/currency/currency';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { stepFlowSession, type StepFlowTrade } from '@/services/step-flow.service';
import { Arrow, TickChart, tickTime } from './tick-chart';
import './step-flow.scss';

const markets = ['stpRNG', 'stpRNG2', 'stpRNG3', 'stpRNG4', 'stpRNG5'];
const marketName = (symbol: string) => 'Step Index ' + (markets.indexOf(symbol) + 1) * 100;
const noTrades: StepFlowTrade[] = [];
const fields = [
    ['stake', 'Base stake'],
    ['multiplier', 'Martingale'],
    ['takeProfit', 'Take profit'],
    ['stopLoss', 'Stop loss'],
] as const;
const signed = (amount: number, digits: number) => (amount > 0 ? '+' : '') + amount.toFixed(digits);

const History = memo(function History({ trades, digits }: { trades: StepFlowTrade[]; digits: number }) {
    return trades.length ? (
        <div className='sf-orders' tabIndex={0} role='region' aria-label='Latest 100 orders'>
            <table>
                <thead>
                    <tr>
                        {[
                            'Signal (UTC)',
                            'Market',
                            'Side',
                            'Stake',
                            'Entry',
                            'Exit',
                            'Result',
                            'Net P/L',
                            'Contract ID',
                        ].map(label => (
                            <th scope='col' key={label}>
                                {label}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {trades.map(trade => (
                        <tr key={trade.id}>
                            <td>{tickTime(trade.epoch)}</td>
                            <td>{marketName(trade.symbol)}</td>
                            <td>
                                <span className={trade.direction === 'Rise' ? 'sf-up' : 'sf-down'}>
                                    <Arrow up={trade.direction === 'Rise'} />
                                    {trade.direction}
                                </span>
                            </td>
                            <td>
                                {trade.stake.toFixed(digits)}
                                {trade.level > 0 && <small>Level {trade.level}</small>}
                            </td>
                            <td>{trade.entry?.toFixed(1) ?? '—'}</td>
                            <td>{trade.exit?.toFixed(1) ?? '—'}</td>
                            <td>
                                {trade.status}
                                {trade.estimate && trade.profit == null && (
                                    <small>{trade.estimate === 'Won' ? 'Estimated win' : 'Estimated loss'}</small>
                                )}
                                {trade.message && <small>{trade.message}</small>}
                            </td>
                            <td className={trade.profit > 0 ? 'sf-up' : trade.profit < 0 ? 'sf-down' : ''}>
                                {trade.profit == null ? '—' : signed(trade.profit, digits)}
                            </td>
                            <td>{trade.contractId ?? '—'}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    ) : (
        <p className='sf-empty'>No orders yet. New orders appear here as soon as they’re submitted.</p>
    );
});

const StepFlow = observer(() => {
    const state = useSyncExternalStore(stepFlowSession.subscribe, stepFlowSession.getSnapshot);
    const { authData, isAuthorized } = useApiBase();
    const { run_panel } = useStore();
    const loggedIn = Boolean(isAuthorized && authData?.loginid && authData.currency);
    const demo = Number(authData?.is_virtual) === 1;
    const showSession = Boolean(loggedIn && state.account === authData.loginid);
    const currency = loggedIn ? authData.currency : 'USD';
    const digits = getDecimalPlaces(currency);
    const busy = state.running || state.locked;
    const [symbol, setSymbol] = useState(() => state.symbol || markets[0]);
    const settings = busy || showSession ? state.settings : undefined;
    const [fast, setFast] = useState(() => settings?.fast ?? true);
    const [slots, setSlots] = useState(() => Math.max(2, settings?.maxOpen ?? 2));
    const [values, setValues] = useState(() => ({
        stake: String(settings?.stake ?? 1),
        multiplier: String(settings?.multiplier ?? 2.1),
        takeProfit: String(settings?.takeProfit ?? 5),
        stopLoss: String(settings?.stopLoss ?? 5),
    }));
    const [error, setError] = useState('');
    const [confirmed, setConfirmed] = useState('');
    const otherBot = run_panel.is_running || run_panel.has_open_contract;
    const live = state.feed === 'live' && state.symbol === symbol;
    const ready = live && state.signal?.moves === 12;
    const trades = showSession ? state.trades : noTrades;
    const profit = showSession ? state.profit : 0;
    const exposure = showSession ? state.exposure : 0;
    const active = showSession && state.running;
    const nextStake = active ? state.nextStake : Number(values.stake);
    const martingale = Number(values.multiplier) > 1;
    const needsConsent = loggedIn && !demo && confirmed !== authData.loginid;
    const latestQuote =
        showSession && state.symbol === state.settings?.symbol
            ? Object.values(state.quotes).sort((a, b) => b.epoch - a.epoch)[0]
            : undefined;

    useEffect(() => stepFlowSession.watch(symbol), [symbol]);
    useEffect(() => {
        setConfirmed('');
        setError('');
    }, [authData?.loginid, isAuthorized]);
    useEffect(() => {
        if (!busy) return;
        const warn = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = '';
        };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [busy]);

    function start(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!loggedIn || busy || !ready || otherBot || needsConsent) return;
        setError('');
        try {
            stepFlowSession.start(
                {
                    symbol,
                    fast,
                    maxOpen: fast ? slots : 1,
                    stake: Number(values.stake),
                    multiplier: Number(values.multiplier),
                    takeProfit: Number(values.takeProfit),
                    stopLoss: Number(values.stopLoss),
                },
                authData.loginid,
                currency
            );
            setConfirmed('');
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'Could not start trading.');
        }
    }

    function login() {
        const dialog = document.getElementById('api-login-dialog');
        if (dialog instanceof HTMLDialogElement) {
            if (!dialog.open) dialog.showModal();
        } else setError('Use Log in in the account menu to connect to Deriv.');
    }

    return (
        <section className='sf' aria-labelledby='sf-title'>
            <header className='sf-row sf-head'>
                <div className='sf-title'>
                    <h1 id='sf-title'>Step Rise/Fall</h1>
                    <span className={'sf-feed' + (live ? ' sf-live' : '')} role='status'>
                        {live ? 'Live ticks' : state.feed === 'stale' ? 'Feed delayed' : 'Connecting'}
                    </span>
                </div>
                <label className='sf-select'>
                    Market
                    <select
                        aria-label='Market'
                        disabled={busy}
                        value={symbol}
                        onChange={event => {
                            setSymbol(event.target.value);
                            setError('');
                        }}
                    >
                        {markets.map(m => (
                            <option key={m} value={m}>
                                {marketName(m)}
                            </option>
                        ))}
                    </select>
                </label>
            </header>
            <div className='sf-grid'>
                <TickChart ticks={state.ticks} feed={state.feed} signal={state.signal} />
                <form className='sf-panel sf-risk' onSubmit={start}>
                    <div className='sf-row'>
                        <h2>Trade settings</h2>
                        <span className='sf-caption'>
                            {loggedIn ? (demo ? 'Demo' : 'Real') + ' · ' + currency : '1 tick'}
                        </span>
                    </div>
                    <fieldset disabled={busy}>
                        <div className='sf-inputs'>
                            {fields.map(([name, label]) => (
                                <label key={name}>
                                    {label}
                                    <span className='sf-amount'>
                                        <input
                                            type='number'
                                            name={name}
                                            aria-label={name === 'multiplier' ? 'Martingale multiplier' : label}
                                            aria-describedby={name === 'multiplier' ? 'sf-multiplier-hint' : undefined}
                                            required
                                            min={name === 'multiplier' ? 1 : 10 ** -digits}
                                            step={name === 'multiplier' ? 0.01 : 10 ** -digits}
                                            inputMode='decimal'
                                            value={values[name]}
                                            onChange={event => {
                                                setValues({ ...values, [name]: event.target.value });
                                                setError('');
                                            }}
                                        />
                                        <span aria-hidden='true'>{name === 'multiplier' ? '×' : currency}</span>
                                    </span>
                                </label>
                            ))}
                        </div>
                        <div className='sf-next' aria-label='Next stake' role='status'>
                            <span>Next stake</span>
                            <strong>
                                {active && state.waitingForOutcome
                                    ? 'Awaiting outcome'
                                    : nextStake != null && Number.isFinite(nextStake) && nextStake > 0
                                      ? nextStake.toFixed(digits) + ' ' + currency
                                      : '—'}
                            </strong>
                            <span className='sf-caption'>
                                {martingale ? 'Level ' + (active ? state.level : 0) : 'Fixed stake'}
                                {active && state.provisional && ' · Estimated'}
                            </span>
                        </div>
                        <p className='sf-hint' id='sf-multiplier-hint'>
                            Losses multiply the next stake. A win resets it to base. Set 1× to disable Martingale.
                        </p>
                        <label className='sf-row sf-fast'>
                            <span>Fast execution</span>
                            <input
                                type='checkbox'
                                role='switch'
                                checked={fast}
                                onChange={event => setFast(event.target.checked)}
                            />
                        </label>
                        {fast && (
                            <label className='sf-row sf-limit'>
                                Max pending orders
                                <select value={slots} onChange={event => setSlots(Number(event.target.value))}>
                                    <option value={2}>2</option>
                                    <option value={3}>3</option>
                                </select>
                            </label>
                        )}
                        <p className='sf-hint'>
                            {!fast
                                ? 'One order at a time. Wait for settlement before the next trade.'
                                : martingale
                                  ? 'Live ticks estimate each result before settlement. Deriv may correct it. Pending stakes count toward stop loss.'
                                  : 'New signals can trade before earlier orders are confirmed. Pending stakes count toward stop loss.'}
                        </p>
                    </fieldset>
                    {loggedIn && !demo && !busy && (
                        <label className='sf-confirm'>
                            <input
                                type='checkbox'
                                checked={!needsConsent}
                                onChange={event => setConfirmed(event.target.checked ? authData.loginid : '')}
                            />
                            I understand this will use real funds on {authData.loginid}.
                        </label>
                    )}
                    <div className='sf-action'>
                        {state.running ? (
                            <button
                                key='stop'
                                className='sf-primary sf-stop'
                                type='button'
                                onPointerDown={event => {
                                    if (event.button > 0 || event.isPrimary === false) return;
                                    event.preventDefault();
                                    stepFlowSession.stop();
                                }}
                                onClick={event => {
                                    event.preventDefault();
                                    stepFlowSession.stop();
                                }}
                            >
                                Stop trading
                            </button>
                        ) : state.locked ? (
                            <button className='sf-primary' type='button' disabled>
                                Awaiting settlement
                            </button>
                        ) : !loggedIn ? (
                            <button className='sf-primary' type='button' aria-haspopup='dialog' onClick={login}>
                                Connect Deriv account
                            </button>
                        ) : (
                            <button
                                key='start'
                                className='sf-primary'
                                type='submit'
                                disabled={!ready || otherBot || needsConsent}
                            >
                                {demo ? 'Start demo trading' : 'Start real trading'}
                            </button>
                        )}
                        {error && (
                            <p className='sf-down' role='alert'>
                                {error}
                            </p>
                        )}
                        <p role='status' className='sf-hint'>
                            {busy && !showSession
                                ? 'Reconnect the original trading account to view its orders.'
                                : otherBot && !busy
                                  ? 'Stop Bot Builder before trading.'
                                  : showSession && (busy || state.status !== 'Ready')
                                    ? state.status
                                    : !loggedIn
                                      ? 'Watch live prices without signing in.'
                                      : !ready
                                        ? 'Waiting for 12 uninterrupted price moves.'
                                        : 'Ready for a new session. Start resets session totals.'}
                        </p>
                        {busy && <p className='sf-hint'>Keep this app open. Submitted orders can settle after Stop.</p>}
                    </div>
                </form>
            </div>
            <section className='sf-panel sf-session' aria-label='Session results'>
                <div className='sf-row'>
                    <h2>
                        Trading session <span className='sf-caption'>· {currency}</span>
                    </h2>
                    <button
                        className='sf-clear'
                        type='button'
                        disabled={busy || !showSession}
                        onClick={() => stepFlowSession.clear()}
                    >
                        Clear history
                    </button>
                </div>
                <dl className='sf-stats'>
                    <div>
                        {showSession && state.trades.some(row => row.estimate) && (
                            <>
                                <dt>Estimated live P/L</dt>
                                <dd>{signed(state.liveProfit, digits)}</dd>
                            </>
                        )}
                        <dt>Settled P/L</dt>
                        <dd className={profit > 0 ? 'sf-up' : profit < 0 ? 'sf-down' : ''}>{signed(profit, digits)}</dd>
                    </div>
                    <div>
                        <dt>Wins / losses</dt>
                        <dd>
                            {showSession ? state.wins : 0} / {showSession ? state.losses : 0}
                        </dd>
                    </div>
                    <div>
                        <dt>Pending</dt>
                        <dd>{showSession ? state.open : 0}</dd>
                    </div>
                    <div>
                        <dt>At risk</dt>
                        <dd>{exposure.toFixed(digits)}</dd>
                    </div>
                    <div>
                        <dt>Worst case P/L</dt>
                        <dd>{signed(profit - exposure, digits)}</dd>
                    </div>
                    <div>
                        <dt>Last net quote</dt>
                        <dd>
                            {latestQuote ? ((latestQuote.payout / latestQuote.ask - 1) * 100).toFixed(1) + '%' : '—'}
                        </dd>
                    </div>
                </dl>
                <dl className='sf-stats sf-records' aria-label='Session records'>
                    <div>
                        <dt>Highest stake</dt>
                        <dd>{showSession && state.highestStake ? state.highestStake.toFixed(digits) : '—'}</dd>
                    </div>
                    <div>
                        <dt>Most consecutive wins</dt>
                        <dd>{showSession ? state.longestWins : 0}</dd>
                    </div>
                    <div>
                        <dt>Most consecutive losses</dt>
                        <dd>{showSession ? state.longestLosses : 0}</dd>
                    </div>
                </dl>
                <History trades={trades} digits={digits} />
            </section>
            <p className='sf-foot'>
                A December 2026 fixed-stake replay won 49.78% of signals and lost 2.78% of stakes at the sampled payout,
                before execution delays. Martingale can increase losses quickly. Test with demo funds first.
            </p>
        </section>
    );
});

export default StepFlow;
