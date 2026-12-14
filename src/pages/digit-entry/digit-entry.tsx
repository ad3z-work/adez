import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { observer } from 'mobx-react-lite';
import { localize } from '@deriv-com/translations';
import Button from '@/components/shared_ui/button';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { DIGIT_ENTRY_CONTRACTS, isVolatilityIndex, type DigitContract } from '@/services/digit-entry-rules';
import { consecutiveSession, digitEntrySession, initialDigitEntryState, subscribeToDigitEntry } from '@/services/digit-entry.service';
import { loadVolatilityMarkets } from '@/services/volatility-markets';
import TradeHistory from './trade-history';
import LiveMarkets from './live-markets';
import '../ai/ai.scss';
import './digit-entry.scss';

const amountFields = [
    { name: 'stake', label: 'Base stake', value: '1' },
    { name: 'takeProfit', label: 'Take profit', value: '5' },
    { name: 'stopLoss', label: 'Stop loss', value: '5' },
] as const;

const blockedEntryLabels = {
    previousDigit: 'Previous digit missing or did not match the contract',
    activeOrder: 'Order pending or open',
    unconfirmedOrder: 'Previous order unconfirmed',
    cooldown: 'Rate limit or cooldown',
    connection: 'Trading connection unavailable',
    riskLimit: 'Stop-loss budget',
    sendFailed: 'Order could not be sent',
} as const;

const DigitEntry = observer(({ consecutive = false }: { consecutive?: boolean }) => {
    const session = consecutive ? consecutiveSession : digitEntrySession;
    const titleId = consecutive ? 'consecutive-title' : 'digit-entry-title';
    const { run_panel } = useStore();
    const { authData, isAuthorized } = useApiBase();
    const state = useSyncExternalStore(subscribeToDigitEntry, session.getSnapshot);
    const [error, setError] = useState('');
    const [contract, setContract] = useState<DigitContract>(state.settings?.contract ?? 'DIGITEVEN');
    const [entry, setEntry] = useState(String(state.settings?.entry ?? 4));
    const [markets, setMarkets] = useState<Awaited<ReturnType<typeof loadVolatilityMarkets>>>([]);
    const [selection, setSelection] = useState<readonly string[] | null>(state.settings?.symbols ?? null);
    const [marketError, setMarketError] = useState('');
    const [marketRequest, setMarketRequest] = useState(0);
    const symbols = markets.map(market => market.symbol).filter(symbol => selection === null || selection.includes(symbol));
    const currency = authData?.currency;
    const builderActive = run_panel.is_running || run_panel.has_open_contract;
    const account = authData?.loginid || '';
    const sessionState = isAuthorized && state.account === account ? state : initialDigitEntryState;
    const blockedReasons = (Object.keys(blockedEntryLabels) as (keyof typeof blockedEntryLabels)[])
        .filter(reason => sessionState.blockedEntries[reason] > 0);

    useEffect(() => {
        const controller = new AbortController();
        void loadVolatilityMarkets(controller.signal).then(result => {
            if (controller.signal.aborted) return;
            const eligible = result.filter(({ symbol, name }) => isVolatilityIndex(symbol, name));
            setMarkets(eligible);
            if (!eligible.length) setMarketError(localize('Deriv returned no Volatility markets.'));
        }, () => {
            if (!controller.signal.aborted) setMarketError(localize('Could not load Volatility markets.'));
        });
        return () => controller.abort();
    }, [marketRequest]);

    function start(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!isAuthorized || !authData || builderActive || !symbols.length) return;
        setError('');
        const fields = new FormData(event.currentTarget);
        try {
            session.start({
                consecutive, symbols, contract, entry: Number(entry), stake: Number(fields.get('stake')),
                takeProfit: Number(fields.get('takeProfit')), stopLoss: Number(fields.get('stopLoss')),
                multiplier: Number(fields.get('multiplier')), after: Number(fields.get('after')),
            }, authData.loginid, authData.currency);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : localize('Could not start the bot.'));
        }
    }

    return (
        <section className='ai-trading digit-entry' aria-labelledby={titleId}>
            <header className='ai-trading__header'>
                <h1 id={titleId}>{consecutive ? localize('Consecutive') : localize('Digit Entry')}</h1>
                <p>{consecutive
                    ? localize('Choose Even or Odd. Three matching digits in a row on one market trigger a one-tick order targeting the fourth digit.')
                    : localize('A one-tick order requires both your entry digit and a previous digit that fits the selected contract on the same market.')}</p>
                <p>{authData && isAuthorized
                    ? localize('{{mode}} account · {{id}}', { mode: authData.is_virtual ? localize('Demo') : localize('Real money'), id: authData.loginid })
                    : localize('Log in to a Deriv trading account to start.')}</p>
                {builderActive && <p>{localize('Stop Bot Builder before starting this bot.')}</p>}
            </header>
            <div className='ai-trading__grid digit-entry__layout'>
                <LiveMarkets markets={state.markets} />
                <form className='ai-trading__settings' onSubmit={start}>
                    <h2>{localize('Entry and risk settings')}</h2>
                    <fieldset disabled={state.running}>
                        <label>
                            {localize('Contract')}
                            <select value={contract} onChange={event => setContract(event.target.value as DigitContract)}>
                                {Object.entries(DIGIT_ENTRY_CONTRACTS)
                                    .filter(([value]) => !consecutive || value === 'DIGITEVEN' || value === 'DIGITODD')
                                    .map(([value, label]) => (
                                    <option key={value} value={value}>{localize(label)}</option>
                                ))}
                            </select>
                        </label>
                        {!consecutive && <label>
                            {localize('Entry digit')}
                            <select value={entry} onChange={event => setEntry(event.target.value)}>
                                {Array.from({ length: 10 }, (_, digit) => <option key={digit} value={digit}>{digit}</option>)}
                            </select>
                        </label>}
                        <fieldset className='digit-entry__market-picker'>
                            <legend>{localize('Volatility markets')}</legend>
                            {marketError ? <div>
                                <p role='alert'>{marketError}</p>
                                <Button type='button' secondary onClick={() => {
                                    setMarketError('');
                                    setMarketRequest(value => value + 1);
                                }}>{localize('Retry')}</Button>
                            </div> : markets.length ? <>
                                <div className='digit-entry__market-actions'>
                                    <Button type='button' secondary disabled={symbols.length === markets.length}
                                        onClick={() => setSelection(null)}>{localize('Select all')}</Button>
                                    <Button type='button' secondary disabled={!symbols.length}
                                        onClick={() => setSelection([])}>{localize('Clear selection')}</Button>
                                </div>
                                <p role='status'>{symbols.length
                                    ? localize('{{count}} selected', { count: symbols.length })
                                    : localize('Select at least one market to start.')}</p>
                                {markets.map(({ symbol, name }) => {
                                    const checked = symbols.includes(symbol);
                                    return (
                                        <label key={symbol} className='digit-entry__market-option' data-selected={checked}>
                                            <input type='checkbox' checked={checked} onChange={event => {
                                                setSelection(event.target.checked ? [...symbols, symbol] : symbols.filter(value => value !== symbol));
                                            }} />
                                            <span>{name}</span>
                                        </label>
                                    );
                                })}
                            </> : <p role='status'>{localize('Loading Volatility markets…')}</p>}
                        </fieldset>
                        {amountFields.map(field => (
                            <label key={field.name}>
                                {localize(field.label)}{currency ? ` (${currency})` : ''}
                                <input name={field.name} type='number' min='0.00000001' step='any' defaultValue={state.settings?.[field.name] ?? field.value} required />
                            </label>
                        ))}
                        <label>
                            {localize('Martingale multiplier')}
                            <input name='multiplier' type='number' min='1' step='any' defaultValue={state.settings?.multiplier ?? 1} required />
                        </label>
                        <label>
                            {localize('Martingale after consecutive losses')}
                            <input name='after' type='number' min='1' step='1' defaultValue={state.settings?.after ?? 1} required />
                        </label>
                        <p>{localize('A multiplier of 1 keeps the stake fixed. A win resets the loss streak and stake.')}</p>
                    </fieldset>
                    <div className='ai-trading__actions'>
                        <Button type='submit' primary disabled={!isAuthorized || builderActive || state.running || !symbols.length}>{localize('Start')}</Button>
                        <Button type='button' secondary disabled={!state.running || state.stopping}
                            onClick={() => session.stop()}>{localize('Stop')}</Button>
                    </div>
                    {error && <p role='alert'>{error}</p>}
                </form>
                <div className='ai-trading__results digit-entry__trades'>
                    <p role='status'>{state.status}</p>
                    <dl className='ai-trading__metrics' aria-label={localize('Entry signals')}>
                        <div><dt>{localize('Entry matches')}</dt><dd>{sessionState.entryMatches}</dd></div>
                        <div><dt>{localize('Orders sent')}</dt><dd>{sessionState.entryOrdersSent}</dd></div>
                        <div><dt>{localize('Blocked matches')}</dt><dd>{sessionState.entryMatches - sessionState.entryOrdersSent}</dd></div>
                    </dl>
                    {blockedReasons.length > 0 && (
                        <details className='digit-entry__blocked-details'>
                            <summary>{localize('Why matches were blocked')}</summary>
                            <dl>{blockedReasons.map(reason => (
                                <div key={reason}>
                                    <dt>{localize(blockedEntryLabels[reason])}</dt>
                                    <dd>{sessionState.blockedEntries[reason]}</dd>
                                </div>
                            ))}</dl>
                        </details>
                    )}
                    <dl className='ai-trading__metrics'>
                        <div><dt>{localize('Session P/L')}</dt><dd>{Number(sessionState.profit.toFixed(8))} {currency}</dd></div>
                        <div><dt>{localize('Largest stake')}</dt><dd>{sessionState.largestStake ? `${sessionState.largestStake} ${currency}` : '—'}</dd></div>
                        <div><dt>{localize('Settled trades')}</dt><dd>{sessionState.trades}</dd></div>
                        <div><dt>{localize('Wins')}</dt><dd className='digit-entry__trade-win'>{sessionState.wins}</dd></div>
                        <div><dt>{localize('Losses')}</dt><dd className='digit-entry__trade-loss'>{sessionState.lostTrades}</dd></div>
                        <div><dt>{localize('Martingale loss count')}</dt><dd>{sessionState.losses}</dd></div>
                        <div><dt>{localize('Longest win streak')}</dt><dd className='digit-entry__trade-win'>{sessionState.streaks.longestWins}</dd></div>
                        <div><dt>{localize('Longest loss streak')}</dt><dd className='digit-entry__trade-loss'>{sessionState.streaks.longestLosses}</dd></div>
                    </dl>
                    <TradeHistory history={sessionState.history} onClear={() => session.clearHistory(account)} />
                </div>
            </div>
        </section>
    );
});

export default DigitEntry;
