import { type FormEvent,useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { getDecimalPlaces } from '@/components/shared/utils/currency/currency';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$, isAuthorized$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { getRotationOrder } from '@/external/bot-skeleton/services/tradeEngine/utils/market-rotation';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { acquireAiRun } from '@/services/ai-run-lock';
import { getPersonalToken, getPersonalTokenAccount } from '@/services/deriv-personal-token.service';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import type { HedgeMarket } from '@/services/hedging-rules';
import { loadHedgeMarkets } from '@/services/volatility-markets';
import type { Candle } from '../forex/analysis';
import MinuteChart from './chart';
import { type Broker, direction, MinuteSession, type Mode, validSettings } from './engine';
import { watch } from './feed';
import { saveTrade } from './history';
import { watchSale } from './sale-stream';
import { hasPendingOrder, lastSession, rememberSession } from './session-status';
import Trades from './trades';
import '../forex/forex.scss';

const time = (epoch?: number) => epoch ? new Date(epoch * 1000).toISOString().slice(11, 19) : '—';
const inputs = [['stake', 'Stake', 1], ['multiplier', 'Martingale ×', 2.1], ['target', 'Take profit', 10], ['loss', 'Stop loss', 10]] as const;

type Props = { visible?: boolean; onRunning?: (running: boolean) => void; title: string; interval: 60 | 300; metals?: HedgeMarket[]; currencies?: HedgeMarket[] };

const CandleTrader = observer(({ title, visible = true, onRunning, interval, metals = [], currencies = [] }: Props) => {
    const forex = interval === 300;
    const { authData, isAuthorized, isAuthorizing } = useApiBase();
    const { run_panel } = useStore();
    const login = authData?.loginid || '';
    const account = isAuthorized ? login : '';
    const currency = authData?.currency || '';
    const demo = Number(authData?.is_virtual) === 1;
    const places = getDecimalPlaces(currency || 'USD');
    const [markets, list] = useState<HedgeMarket[]>([]);
    const [symbol, select] = useState(metals[0]?.symbol || '');
    const [volatilitySide, choose] = useState<Mode>('Rise');
    const [chartVersion, setChartVersion] = useState(0);
    const [retry, reload] = useState(0);
    const [error, warn] = useState('');
    const [feed, update] = useState<{ bars: Candle[]; digits: number; tick: number }>();
    const [lastStop, setLastStop] = useState('');
    const [lastSkip, setLastSkip] = useState('');
    const [status, report] = useState('Monitoring only');
    const [running, run] = useState(false);
    const [stopping, wait] = useState(false);
    const storage = account && currency ? (forex ? 'forex-5m-v1/' : 'volatility-1m-v1/') + account + '/' + currency : '';
    const [summary, show] = useState({ net: 0, next: 0, label: '' });
    const session = useRef<MinuteSession | null>(null);
    const owner = useRef<{ login: string; currency: string } | null>(null);
    const [estimate, preview] = useState('');
    const [planned, plan] = useState('');
    const side: Mode = forex ? 'Candle color' : volatilitySide;
    const chartOnly = currencies.some(m => m.symbol === symbol);
    const market = [...markets, ...metals, ...currencies].find(m => m.symbol === symbol);
    const reconnecting = !isAuthorized || !login || !currency || (forex && (isAuthorizing || !api_base.isCurrentSocketAuthorized));
    const bars = feed?.bars || [];
    const previous = bars[bars.length - 2];
    const current = bars[bars.length - 1];

    useEffect(() => {
        if (forex) return;
        const abort = new AbortController();
        if (!markets.length) void loadHedgeMarkets(abort.signal).then(items => {
            if (abort.signal.aborted) return;
            if (!items.length) return warn('No Volatility indices available.');
            list(items);
            select(currentSymbol => currentSymbol || items[0].symbol);
        }).catch(() => { if (!abort.signal.aborted) warn('Could not load Volatility indices.'); });
        return () => abort.abort();
    }, [forex, retry, markets.length]);

    useEffect(() => {
        if (!symbol) return;
        return watch(symbol, (data, digits, tick) => {
            session.current?.observeTick(tick);
            warn('');
            update({ bars: data, digits, tick });
        },
            (...args) => { void session.current?.boundary(...args); },
            text => { warn(text); update(undefined); session.current?.invalidateFeed(); }, interval);
    }, [symbol, retry, interval]);

    useEffect(() => {
        if (!running) setLastStop(lastSession(storage));
    }, [storage, running]);

    useEffect(() => {
        const hidden = () => { if (!forex && document.hidden) session.current?.stop('Stopped when the page was hidden.'); };
        document.addEventListener('visibilitychange', hidden);
        return () => {
            document.removeEventListener('visibilitychange', hidden);
            session.current?.stop('Trading page closed.');
        };
    }, [forex]);

    useEffect(() => {
        const current = owner.current;
        if (current && current.login === login && current.currency === currency) return;
        // Reauthorization may temporarily clear part or all of the account.
        // A stored identity can keep the session paused, never authorize a buy.
        if (current && forex && (!login || login === current.login) && (!currency || currency === current.currency)) {
            const selected = localStorage.getItem('active_loginid');
            const sameAccount = getPersonalToken()
                ? getPersonalTokenAccount()?.account_id === current.login
                : (!selected || selected === current.login) && DerivWSAccountsService.getStoredAccounts()?.some(
                    item => item.account_id === current.login && item.status === 'active' && item.currency === current.currency
                );
            if (sameAccount) return;
        }
        if (current) session.current?.stop('Account changed or logged out.');
        show({ net: 0, next: 0, label: '' });
    }, [login, currency, forex, isAuthorized]);

    function start(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (chartOnly || !account || !currency || !market || session.current || !feed) return;
        if (forex && hasPendingOrder(storage)) return report('Waiting for a previous purchase to settle. Check Transactions.');
        const form = new FormData(event.currentTarget);
        const settings = { symbol, currency, side, fast: !forex && side === 'Alternating', precision: places, stake: Number(form.get('stake')),
            multiplier: Number(form.get('multiplier')), target: Number(form.get('target')), loss: Number(form.get('loss')) };
        if (!validSettings(settings)) return report('Use positive amounts in account precision, stake ≤ stop loss and multiplier ≥ 1.');
        const api = api_base.api;
        const connected = () => isAuthorized$.getValue() && (forex ? api_base.isCurrentSocketAuthorized : api_base.api === api) && api_base.api?.connection?.readyState === WebSocket.OPEN &&
            authData$.getValue()?.loginid === account && authData$.getValue()?.currency === currency &&
            !api_base.is_running && !run_panel.is_running && !run_panel.has_open_contract && !getRotationOrder(account);
        if (!connected()) return report('Reconnect to Deriv or stop the other bot first.');
        if (!demo && !window.confirm('Start real-money ' + side + ' on ' + market.name + ' for ' + account +
            '? Stake ' + settings.stake + ' ' + currency + ', multiplier ' + settings.multiplier + '×, stop loss ' +
            settings.loss + ' ' + currency + '.' + (forex ?
                ' Trading continues across app tabs. Stakes are capped at your remaining stop-loss budget.' : '') + (settings.fast ?
                ' A new trade may open using an estimated result before Deriv settles. The estimate can be wrong.' : ''))) return;
        const release = acquireAiRun();
        if (!release) return report('Stop the other automated session first.');
        const label = market.name + ' · ' + side + ' · ' + currency;
        const broker: Broker = {
            watchSale: (id, receive) => watchSale(api_base.api, id, receive),
            send(body) {
                if (!connected()) return Promise.reject(new Error('Account or connection changed.'));
                return (api_base.api as unknown as Broker).send(body);
            },
        };
        owner.current = { login: account, currency };
        session.current = new MinuteSession(settings, broker, connected, report,
            (trade, net, next) => {
                saveTrade(storage, { ...trade, market: market.name });
                const live = authData$.getValue();
                if (owner.current?.login !== account || owner.current.currency !== currency ||
                    (live?.loginid && live.loginid !== account) || (live?.currency && live.currency !== currency)) return;
                preview('');
                plan(session.current?.plannedDirection ?? '');
                show({ net, next, label });
            }, reason => {
                rememberSession(storage, market.name, reason);
                preview('');
                release();
                session.current = null;
                owner.current = null;
                run(false);
                onRunning?.(false);
                wait(false);
                report(reason);
            }, Math.floor(feed.tick / interval) * interval,
            trade => {
                plan('');
                saveTrade(storage, { ...trade, market: market.name });
            }, (nextSide, next, won) => {
                preview('Estimated ' + (won ? 'win' : 'loss') + ' · ' + nextSide + ' · ' + next.toFixed(places) + ' ' + currency);
                show(old => ({ ...old, next }));
            }, (opening, reason) => setLastSkip(time(opening) + ' UTC · ' + reason));
        session.current.observeTick(feed.tick);
        setLastSkip('');
        show({ net: 0, next: settings.stake, label });
        plan('');
        rememberSession(storage, market.name);
        run(true);
        onRunning?.(true);
        report(forex ? 'Waiting for the next five-minute close.' : 'Waiting for the next matching close.');
    }

    const transactions = <Trades key={storage} storage={storage} account={account || ''} currency={currency} places={places} running={running} />;
    return <section className='fx' style={visible ? undefined : { display: 'none' }}>
        <header><div><h1>{title}</h1><p>{forex ? 'Forex & metals · 5 minutes' : 'Volatility indices · 1 minute'} · UTC</p></div>
            <label>Market<select style={{ minWidth: 0, maxWidth: '100%' }} disabled={running}
                value={symbol} onChange={e => { update(undefined); warn(''); report('Monitoring only'); select(e.target.value); }}>
                {!symbol && <option value='' disabled>Choose a market</option>}
                {(forex ? [['Metals · 5m', metals], ['Forex · 5m chart only', currencies]] as const
                    : [['Volatility · 1m', markets]] as const)
                    .map(([label, items]) => <optgroup key={label} label={label}>
                        {items.map(m => <option key={m.symbol} value={m.symbol}>{m.name}</option>)}
                    </optgroup>)}
            </select></label>
        </header>
        {!running && lastStop && <p role='status'>{lastStop}</p>}
            <div className='fx-row'><strong>{summary.label || 'Session trades'}</strong>
                {forex && running && <strong>{stopping ? 'Stopping' : reconnecting ? 'Reconnecting' :
                    !feed ? 'Running · Checking broker candles' : 'Running'}</strong>}
                {running && !stopping && side === 'Alternating' && planned && <strong role='status'>Next contract · {planned}</strong>}
                <span>Net P/L {summary.net.toFixed(places)} · Next stake {running && !stopping ? summary.next.toFixed(places) : '—'}</span></div>
        {!forex && transactions}
        <div className='fx-grid'>
            <article className='fx-orders'>
                <div className='fx-row'><strong>{market?.name || 'Loading markets…'}</strong>
                    <span>{feed ? 'Live · ' + time(feed.tick) : 'Waiting for data'}</span>
                    {forex && <button type='button' onClick={() => setChartVersion(version => version + 1)}>Reload chart</button>}
                </div>
                {error && <p role='alert'>{error} <button onClick={() => { warn(''); reload(retry + 1); }}>Reconnect</button></p>}
                {visible && symbol && <MinuteChart chartId={forex ? 'forex-5m' : 'rise-fall'} key={symbol + ':' + chartVersion} symbol={symbol} interval={interval} />}
                {feed && current && <>
                    <div className='fx-row'><strong>Last close · {previous ? direction(previous) : '—'}</strong>
                        <span>Next opening · {time(current.epoch + interval)}</span></div>
                    {previous && <p>Previous open {previous.open.toFixed(feed.digits)} · Close {previous.close.toFixed(feed.digits)}</p>}
                </>}
                <p>{chartOnly ? 'Chart only. Deriv did not offer five-minute Rise/Fall contracts for this pair.' :
                    forex ? 'Every five minutes, a green close signals Rise and a red close signals Fall. A flat candle gives no signal. Wins and losses change only the stake.' :
                    side === 'Alternating'
                    ? 'Start with Rise after green or Fall after red. Keep the direction on a win and switch on a loss. A flat candle cannot start a session.'
                    : side === 'Rise' ? 'Rise follows a green candle.' : 'Fall follows a red candle.'}</p>
            </article>
            <article className='fx-orders'>
                <h3>Session settings {currency && '· ' + currency}</h3>
                {chartOnly ? <p>Choose XAUUSD or XAGUSD for five-minute trading.</p> : <form onSubmit={start}>
                    <fieldset disabled={running}>
                         {forex ? <p>Contract · Follow candle color · 5m</p> : <label>Contract<select value={side} onChange={e => choose(e.target.value as Mode)}>
                            <option>Rise</option><option>Fall</option><option>Alternating</option>
                        </select></label>}
                        {inputs.map(([name, title, value]) => <label key={name}>{title}
                            <input required name={name} type='number' min={name === 'multiplier' ? 1 : 0}
                                step='any' defaultValue={value} />
                        </label>)}
                    </fieldset>
                    <p>Set 1× for a fixed stake. Losses increase the next stake. A win resets it.</p>
                    {forex && <p>Trading continues across app tabs. If the chart feed drops, the bot can still trade on verified Deriv candles. Each stake is capped at the remaining stop-loss budget.</p>}
                    {!forex && side === 'Alternating' && <p>Fast execution uses the expiry tick before settlement. A wrong estimate can affect the next trade.</p>}
                    {estimate && <strong>{estimate} · Awaiting Deriv</strong>}
                    <p role='status'>{running && !stopping && reconnecting
                        ? 'Paused while Deriv reconnects. Your stake is saved.'
                        : status}</p>
                    {forex && running && lastSkip && <p>Last skipped opening · {lastSkip}</p>}
                    {running ? <button key='stop' className='fx-stop' type='button' disabled={stopping}
                        onClick={() => { wait(true); session.current?.stop(); }}>{stopping ? 'Stopped · settling' : 'Stop trading'}</button>
                        : <button key='start' disabled={!account || !currency || !feed || !!reconnecting} type='submit'>
                            {!account ? 'Log in to trade' : demo ? 'Start demo trading' : 'Start real-money trading'}</button>}
                </form>}
                <small>{forex ? 'Keep the app open and your device awake.' : 'Keep this page visible.'} Late openings are skipped. Expiry targets the next candle close. Deriv sets the actual entry and exit ticks. Stop prevents new orders and leaves open contracts to expire.</small>
            </article>
        </div>
        {forex && transactions}
    </section>;
});
export default CandleTrader;
