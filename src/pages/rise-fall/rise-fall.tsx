import { type FormEvent,useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { getDecimalPlaces } from '@/components/shared/utils/currency/currency';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { getRotationOrder } from '@/external/bot-skeleton/services/tradeEngine/utils/market-rotation';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { acquireAiRun } from '@/services/ai-run-lock';
import type { HedgeMarket } from '@/services/hedging-rules';
import { loadHedgeMarkets } from '@/services/volatility-markets';
import type { Candle } from '../forex/analysis';
import MinuteChart from './chart';
import { type Broker, direction, MinuteSession, type Mode, validSettings } from './engine';
import { watch } from './feed';
import { saveTrade } from './history';
import Trades from './trades';
import '../forex/forex.scss';

const time = (epoch?: number) => epoch ? new Date(epoch * 1000).toISOString().slice(11, 19) : '—';
const inputs = [['stake', 'Stake', 1], ['multiplier', 'Martingale ×', 2.1], ['target', 'Take profit', 10], ['loss', 'Stop loss', 10]] as const;

const RiseFall = observer(() => {
    const { authData, isAuthorized } = useApiBase();
    const { run_panel } = useStore();
    const account = isAuthorized ? authData?.loginid : '';
    const currency = authData?.currency || '';
    const demo = Number(authData?.is_virtual) === 1;
    const places = getDecimalPlaces(currency || 'USD');
    const [markets, list] = useState<HedgeMarket[]>([]);
    const [symbol, select] = useState('');
    const [side, choose] = useState<Mode>('Rise');
    const [retry, reload] = useState(0);
    const [error, warn] = useState('');
    const [feed, update] = useState<{ bars: Candle[]; digits: number; tick: number }>();
    const [status, report] = useState('Monitoring only');
    const [running, run] = useState(false);
    const [stopping, wait] = useState(false);
    const storage = account && currency ? 'rise-fall-v1/' + account + '/' + currency : '';
    const [summary, show] = useState({ net: 0, next: 0, label: '' });
    const session = useRef<MinuteSession | null>(null);
    const [estimate, preview] = useState('');
    const [planned, plan] = useState('');
    const market = markets.find(m => m.symbol === symbol);
    const bars = feed?.bars || [];
    const previous = bars[bars.length - 2];
    const current = bars[bars.length - 1];

    useEffect(() => {
        const abort = new AbortController();
        if (!markets.length) void loadHedgeMarkets(abort.signal).then(items => {
            if (abort.signal.aborted) return;
            if (!items.length) return warn('No Volatility indices available.');
            list(items);
            select(items[0].symbol);
        }).catch(() => { if (!abort.signal.aborted) warn('Could not load Volatility indices.'); });
        return () => abort.abort();
    }, [retry, markets.length]);

    useEffect(() => {
        if (!symbol) return;
        return watch(symbol, (data, digits, tick) => { warn(''); update({ bars: data, digits, tick }); },
            (...args) => { void session.current?.boundary(...args); },
            text => { warn(text); update(undefined); session.current?.invalidateFeed(); });
    }, [symbol, retry]);

    useEffect(() => {
        const hidden = () => { if (document.hidden) session.current?.stop('Stopped when the page was hidden.'); };
        document.addEventListener('visibilitychange', hidden);
        show({ net: 0, next: 0, label: '' });
        return () => {
            document.removeEventListener('visibilitychange', hidden);
            session.current?.stop('Account or page changed.');
        };
    }, [account, currency]);

    function start(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!account || !currency || !market || session.current || !feed) return;
        const form = new FormData(event.currentTarget);
        const settings = { symbol, currency, side, fast: side === 'Alternating', precision: places, stake: Number(form.get('stake')),
            multiplier: Number(form.get('multiplier')), target: Number(form.get('target')), loss: Number(form.get('loss')) };
        if (!validSettings(settings)) return report('Use positive amounts in account precision, stake ≤ stop loss and multiplier ≥ 1.');
        const api = api_base.api;
        const connected = () => api_base.api === api && api?.connection?.readyState === WebSocket.OPEN &&
            authData$.getValue()?.loginid === account && authData$.getValue()?.currency === currency &&
            !api_base.is_running && !run_panel.is_running && !run_panel.has_open_contract && !getRotationOrder(account);
        if (!connected()) return report('Reconnect to Deriv or stop the other bot first.');
        if (!demo && !window.confirm('Start real-money ' + side + ' on ' + market.name + ' for ' + account +
            '? Stake ' + settings.stake + ' ' + currency + ', multiplier ' + settings.multiplier + '×, stop loss ' +
            settings.loss + ' ' + currency + '.' + (settings.fast ?
                ' A new trade may open using an estimated result before Deriv settles. The estimate can be wrong.' : ''))) return;
        const release = acquireAiRun();
        if (!release) return report('Stop the other automated session first.');
        const label = market.name + ' · ' + side + ' · ' + currency;
        session.current = new MinuteSession(settings, api as unknown as Broker, connected, report,
            (trade, net, next) => {
                saveTrade(storage, { ...trade, market: market.name });
                if (authData$.getValue()?.loginid !== account) return;
                preview('');
                plan(session.current?.plannedDirection ?? '');
                show({ net, next, label });
            }, reason => {
                preview('');
                release();
                session.current = null;
                run(false);
                wait(false);
                report(reason);
            }, Math.floor(feed.tick / 60) * 60,
            trade => {
                plan('');
                saveTrade(storage, { ...trade, market: market.name });
            }, (nextSide, next, won) => {
                preview('Estimated ' + (won ? 'win' : 'loss') + ' · ' + nextSide + ' · ' + next.toFixed(places) + ' ' + currency);
                show(old => ({ ...old, next }));
            });
        show({ net: 0, next: settings.stake, label });
        plan('');
        run(true);
        report('Waiting for the next matching close.');
    }

    return <section className='fx'>
        <header><div><h1>Rise and Fall</h1><p>Volatility indices · 1 minute · UTC</p></div>
            <label>Market<select style={{ minWidth: 0, maxWidth: '100%' }} disabled={running || !markets.length}
                value={symbol} onChange={e => { update(undefined); warn(''); select(e.target.value); }}>
                {markets.map(m => <option key={m.symbol} value={m.symbol}>{m.name}</option>)}
            </select></label>
        </header>
            <div className='fx-row'><strong>{summary.label || 'Session trades'}</strong>
                {running && !stopping && side === 'Alternating' && planned && <strong role='status'>Next contract · {planned}</strong>}
                <span>Net P/L {summary.net.toFixed(places)} · Next stake {running && !stopping ? summary.next.toFixed(places) : '—'}</span></div>
        <Trades key={storage} storage={storage} account={account || ''} currency={currency} places={places} running={running} />
        <div className='fx-grid'>
            <article className='fx-orders'>
                <div className='fx-row'><strong>{market?.name || 'Loading markets…'}</strong>
                    <span>{feed ? 'Live · ' + time(feed.tick) : 'Waiting for data'}</span></div>
                {error && <p role='alert'>{error} <button onClick={() => { warn(''); reload(retry + 1); }}>Reconnect</button></p>}
                {symbol && <MinuteChart symbol={symbol} />}
                {feed && current && <>
                    <div className='fx-row'><strong>Last close · {previous ? direction(previous) : '—'}</strong>
                        <span>Next opening · {time(current.epoch + 60)}</span></div>
                    {previous && <p>Previous open {previous.open.toFixed(feed.digits)} · Close {previous.close.toFixed(feed.digits)}</p>}
                </>}
                <p>{side === 'Alternating'
                    ? 'Start with Rise after green or Fall after red. Keep the direction on a win and switch on a loss. A flat candle cannot start a session.'
                    : side === 'Rise' ? 'Rise follows a green candle.' : 'Fall follows a red candle.'}</p>
            </article>
            <article className='fx-orders'>
                <h3>Session settings {currency && '· ' + currency}</h3>
                <form onSubmit={start}>
                    <fieldset disabled={running}>
                        <label>Contract<select value={side} onChange={e => choose(e.target.value as Mode)}>
                            <option>Rise</option><option>Fall</option><option>Alternating</option>
                        </select></label>
                        {inputs.map(([name, title, value]) => <label key={name}>{title}
                            <input required name={name} type='number' min={name === 'multiplier' ? 1 : 0}
                                step='any' defaultValue={value} />
                        </label>)}
                    </fieldset>
                    <p>Set 1× for a fixed stake. Losses increase the next stake. A win resets it.</p>
                    {side === 'Alternating' && <p>Fast execution uses the expiry tick before settlement. A wrong estimate can affect the next trade.</p>}
                    {estimate && <strong>{estimate} · Awaiting Deriv</strong>}
                    <p role='status'>{status}</p>
                    {running ? <button key='stop' className='fx-stop' type='button' disabled={stopping}
                        onClick={() => { wait(true); session.current?.stop(); }}>{stopping ? 'Stopped · settling' : 'Stop trading'}</button>
                        : <button key='start' disabled={!account || !currency || !feed} type='submit'>
                            {!account ? 'Log in to trade' : demo ? 'Start demo trading' : 'Start real-money trading'}</button>}
                </form>
                <small>Keep this page visible. Late openings are skipped. Expiry targets the next minute. Deriv sets the actual entry and exit ticks. Stop prevents new orders and leaves open contracts to expire.</small>
            </article>
        </div>
    </section>;
});
export default RiseFall;
