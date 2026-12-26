import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { observer } from 'mobx-react-lite';
import { localize } from '@deriv-com/translations';
import Button from '@/components/shared_ui/button';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { HEDGE_CONTRACTS, type HedgeMarket, type HedgeMode } from '@/services/hedging-rules';
import { hedgingSession, initialHedgeState, loadHedgeMarkets, type HedgeState } from '@/services/hedging.service';
import StepTickPanel from './step-tick-panel';
import '../ai/ai.scss';
import './hedging.scss';

const fields = [
    ['stake', 'Base stake per leg', 1],
    ['multiplier', 'Martingale multiplier', 1],
    ['takeProfit', 'Take profit', 5],
    ['stopLoss', 'Stop loss', 5],
] as const;

function LegResult({ direction, leg }: { direction: string; leg: HedgeState['pairs'][number]['onlyUps'] }) {
    const result = leg.outcome;
    return (
        <div className='hedging__leg'>
            <strong>{direction}</strong>
            <span>{result ? `${result.profit > 0 ? '+' : ''}${result.profit}` :
                leg.problem ?? (leg.id ? localize('Open') : localize('Awaiting purchase'))}</span>
            {result && <small>
                {localize('Entry')} {result.entry ?? '—'} · {localize('Exit')} {result.exit ?? '—'}
            </small>}
            {leg.id && <small>#{leg.id}</small>}
        </div>
    );
}

const Hedging = observer(() => {
    const { authData, isAuthorized } = useApiBase();
    const { run_panel } = useStore();
    const state = useSyncExternalStore(hedgingSession.subscribe, hedgingSession.getSnapshot);
    const [markets, setMarkets] = useState<HedgeMarket[]>([]);
    const [mode, setMode] = useState<HedgeMode>(() => state.pairs[0]?.mode ?? 'only');
    const [marketSymbol, setMarketSymbol] = useState('');
    const [marketError, setMarketError] = useState('');
    const [loading, setLoading] = useState(true);
    const [reload, setReload] = useState(0);
    const [error, setError] = useState('');
    const builderActive = run_panel.is_running || run_panel.has_open_contract;
    const session = isAuthorized && state.account === authData?.loginid ? state : initialHedgeState;

    useEffect(() => {
        const controller = new AbortController();
        void loadHedgeMarkets(controller.signal, mode).then(result => {
            if (controller.signal.aborted) return;
            setMarkets(result);
            if (!result.length) setMarketError(mode === 'riseFall'
                ? localize('Deriv returned no Step Index markets.')
                : localize('Deriv returned no Volatility markets.'));
        }, failure => {
            if (!controller.signal.aborted) setMarketError(failure.message);
        }).finally(() => {
            if (!controller.signal.aborted) setLoading(false);
        });
        return () => controller.abort();
    }, [mode, reload]);

    function start(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!isAuthorized || !authData || builderActive) return;
        setError('');
        const data = new FormData(event.currentTarget);
        try {
            hedgingSession.start({
                symbol: String(data.get('market') ?? ''), stake: Number(data.get('stake')),
                mode,
                multiplier: Number(data.get('multiplier')), takeProfit: Number(data.get('takeProfit')),
                stopLoss: Number(data.get('stopLoss')),
            }, markets, authData.loginid, authData.currency);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : localize('Could not start Hedging.'));
        }
    }

    return (
        <section className='ai-trading hedging' aria-labelledby='hedging-title'>
            <header className='ai-trading__header'>
                <h1 id='hedging-title'>{localize('Hedging')}</h1>
                <p>{localize('Choose a contract pair for one market. Any winning leg resets the stake. Only two losing legs increase it.')}</p>
                <p>{localize('Trade history shows whether Deriv recorded the same entry tick for both legs.')}</p>
                {!isAuthorized && <p>{localize('Connect a Deriv account to start trading.')}</p>}
                {builderActive && <p>{localize('Stop Bot Builder before starting Hedging.')}</p>}
            </header>
            <div className='ai-trading__grid hedging__layout'>
                <form className='ai-trading__settings' onSubmit={start}>
                    <h2>{localize('Bot settings')}</h2>
                    <fieldset disabled={state.running || state.locked}>
                        <label>
                            {localize('Contract pair')}
                            <select name='mode' value={mode} onChange={event => {
                                setMarkets([]);
                                setLoading(true);
                                setMarketError('');
                                setMarketSymbol('');
                                setMode(event.target.value === 'riseFall' ? 'riseFall' : 'only');
                            }}>
                                <option value='only'>{localize('Only Ups (3 ticks) / Only Downs (2 ticks)')}</option>
                                <option value='riseFall'>{localize('Rise / Fall (2 ticks each)')}</option>
                            </select>
                        </label>
                        <label>
                            {mode === 'riseFall' ? localize('Step Index market') : localize('Volatility market')}
                            <select name='market' required disabled={!markets.length} value={marketSymbol}
                                onChange={event => setMarketSymbol(event.target.value)}>
                                <option value='' disabled>{loading ? localize('Loading markets…') : localize('Select a market')}</option>
                                {markets.map(({ symbol, name }) => <option value={symbol} key={symbol}>{name}</option>)}
                            </select>
                        </label>
                        {fields.map(([name, label, value]) => (
                            <label key={name}>
                                {localize(label)}
                                <input name={name} type='number' defaultValue={value} min={name === 'multiplier' ? 1 : 0.00000001} step='any' required />
                            </label>
                        ))}
                    </fieldset>
                    {marketError && <p role='alert'>{marketError} <button type='button' onClick={() => {
                        setLoading(true);
                        setMarketError('');
                        setReload(value => value + 1);
                    }}>{localize('Retry')}</button></p>}
                    {error && <p role='alert'>{error}</p>}
                    <div className='ai-trading__actions'>
                        <Button type='submit' primary disabled={!isAuthorized || builderActive || !markets.length || state.running || state.locked}>{localize('Start')}</Button>
                        <Button type='button' secondary disabled={!session.running || session.stopping} onClick={() => hedgingSession.stop()}>
                            {localize('Stop')}
                        </Button>
                    </div>
                </form>
                <section className='ai-trading__results' aria-labelledby='hedging-pairs-title'>
                    {mode === 'riseFall' && marketSymbol && <StepTickPanel key={marketSymbol} symbol={marketSymbol} />}
                    <h2 id='hedging-pairs-title'>{localize('Trade pairs')}</h2>
                    <p role='status'>{state.locked ? state.status : session.status}</p>
                    <dl className='ai-trading__metrics'>
                        <div><dt>{localize('Net profit / loss')}</dt><dd>{session.profit.toLocaleString(undefined, { maximumFractionDigits: 8 })} {authData?.currency}</dd></div>
                        <div><dt>{localize('Next stake per leg')}</dt><dd>{session.nextStake || '—'} {session.nextStake ? authData?.currency : ''}</dd></div>
                    </dl>
                    {session.pairs.length ? (
                        <ol className='hedging__pairs'>
                            {session.pairs.map(pair => (
                                <li key={pair.id}>
                                    <strong>{pair.market} · {pair.stake} {authData?.currency} {localize('per leg')}</strong>
                                    {pair.alignment && <p>{{
                                        matched: localize('Matching entry ticks verified'),
                                        different: localize('Entry ticks differed'),
                                        unverified: localize('Entry timing could not be verified'),
                                    }[pair.alignment]}</p>}
                                    <div className='hedging__legs'>
                                        <LegResult direction={localize(HEDGE_CONTRACTS[pair.mode][0].label)} leg={pair.onlyUps} />
                                        <LegResult direction={localize(HEDGE_CONTRACTS[pair.mode][1].label)} leg={pair.onlyDowns} />
                                    </div>
                                </li>
                            ))}
                        </ol>
                    ) : <p>{localize('Trade pairs will appear here when the bot starts.')}</p>}
                </section>
            </div>
        </section>
    );
});

export default Hedging;
