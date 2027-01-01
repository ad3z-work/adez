import { type FormEvent, useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { getDecimalPlaces } from '@/components/shared/utils/currency/currency';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { getRotationOrder } from '@/external/bot-skeleton/services/tradeEngine/utils/market-rotation';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { acquireAiRun } from '@/services/ai-run-lock';
import MinuteChart from '../rise-fall/chart';
import { type Broker, request } from '../rise-fall/engine';
import { watch } from '../rise-fall/feed';
import { readHistory, saveTrade } from '../rise-fall/history';
import Trades from '../rise-fall/trades';
import { enter } from './order';
import { analyse, lower, qualifies, quote, symbol } from './strategy';
import '../forex/forex.scss';

type Scan = ReturnType<typeof analyse>;
const sides = ['Rise', 'Fall'] as const;
const percent = (x: number) => (100 * x).toFixed(1) + '%';

export default observer(function Gold() {
    const { authData, isAuthorized } = useApiBase();
    const { run_panel } = useStore();
    const account = isAuthorized && Number(authData?.is_virtual) === 1 ? authData?.loginid : '';
    const currency = authData?.currency || '';
    const places = getDecimalPlaces(currency || 'USD');
    const storage = account && currency ? 'gold-v1/' + account + '/' + currency : '';
    const [scan, update] = useState<Scan>();
    const [rates, price] = useState<number[]>([]);
    const [error, warn] = useState('Connecting to Deriv…');
    const [status, report] = useState('Monitoring only');
    const [submitting, submit] = useState(false);
    const [running, run] = useState(false);
    const session = useRef<{ stop: (reason: string) => void; check: (data: Scan) => void } | null>(null);

    useEffect(() => {
        let last = 0;
        let opening = false;
        const hide = () => { if (document.hidden) session.current?.stop('Stopped while hidden.'); };
        document.addEventListener('visibilitychange', hide);
        const cancel = watch(symbol, bars => {
            const time = bars[bars.length - 1].epoch;
            if (time === last) return;
            last = time;
            const data = analyse(bars);
            warn('');
            update(data);
            if (opening) session.current?.check(data);
            opening = false;
        }, () => { opening = true; }, message => {
            opening = false;
            last = 0;
            warn(message);
            update(undefined);
            session.current?.stop('Feed interrupted. Restart when connected.');
        }, 300, 3000);
        return () => {
            cancel();
            document.removeEventListener('visibilitychange', hide);
            session.current?.stop('Session ended.');
        };
    }, [storage]);

    useEffect(() => {
        let valid = true;
        price([]);
        if (scan && api_base.api) {
            const api = api_base.api as unknown as Broker;
            void Promise.all(sides.map(async side => {
                try {
                    const { proposal } = await request(api, quote(side, 1, 'USD'));
                    return Number(proposal?.ask_price) / Number(proposal?.payout);
                } catch { return NaN; }
            })).then(values => { if (valid) price(values); });
        }
        return () => { valid = false; };
    }, [scan]);

    function start(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!account || !storage || !scan || session.current) return;
        const stake = Number(new FormData(event.currentTarget).get('stake'));
        if (!(stake > 0 && Number.isFinite(stake)) || Number(stake.toFixed(places)) !== stake)
            return report('Check stake and currency precision.');
        if (readHistory(storage).rows.some(row => row.profit === undefined)) return report('Wait for settlement.');
        const api = api_base.api;
        const connected = () => api_base.api === api && api?.connection?.readyState === WebSocket.OPEN &&
            authData$.getValue()?.loginid === account && Number(authData$.getValue()?.is_virtual) === 1 &&
            authData$.getValue()?.currency === currency && !document.hidden && !api_base.is_running &&
            !run_panel.is_running && !run_panel.has_open_contract && !getRotationOrder(account);
        if (!connected()) return report('Reconnect your demo account or stop the other bot.');
        const release = acquireAiRun();
        if (!release) return report('Stop the other automated session first.');
        let busy = false;
        let sent = false;
        let last = scan.time;
        function stop(reason: string) {
            if (session.current?.stop !== stop) return;
            session.current = null;
            release();
            submit(false);
            run(false);
            report(reason);
        }
        const active = () => session.current?.stop === stop && connected();
        async function check(data: Scan) {
            if (busy || data.time <= last) return;
            last = data.time;
            if (!active()) return stop('Demo connection changed.');
            busy = true;
            try {
                const trade = await enter(api as unknown as Broker, data, stake, currency, active, () => {
                    sent = true;
                    submit(true);
                    report('Order submitted. Waiting for Deriv.');
                });
                if (trade) {
                    saveTrade(storage, trade);
                    stop('Demo order accepted. Tracking settlement below.');
                } else if (active()) report('Skipped this opening. Waiting for the next qualifying setup.');
                else stop('Session interrupted.');
            } catch (e) {
                stop(sent ? 'Order status uncertain. Check Deriv before restarting.' :
                    e instanceof Error ? e.message : 'Quote unavailable.');
            } finally { busy = false; }
        }
        session.current = { stop, check };
        run(true);
        report('Waiting for the next five-minute opening.');
    }

    return <section className='fx'>
        <header><h2>Gold Scout</h2><p>Gold / USD · 5 minutes · Demo only</p></header>
        <div className='fx-grid'>
            <article className='fx-orders'>
                <div className='fx-row'><strong>{scan?.side || 'No trend signal'}</strong>
                    <span>{scan && new Date(scan.time * 1000).toISOString().slice(11, 16) + ' UTC'}</span></div>
                {error && <p role='status'>{error}</p>}
                <MinuteChart chartId='gold-scout' symbol={symbol} interval={300} />
                <p>The last completed candle must agree with the direction of the latest five closes relative to the previous fifteen.</p>
            </article>
            <article className='fx-orders'>
                <h3>Historical screen</h3>
                {scan && sides.map((side, i) => <div key={side}>
                    <div className='fx-row'><strong>{side}</strong>
                        <span>{Number.isFinite(rates[i]) ? 'Break-even ' + percent(rates[i]) : 'Quote unavailable'}</span></div>
                    {scan.samples[side].map((s, j) => <p key={j}>{j ? 'Recent' : 'Earlier'} · {s.wins}/{s.count} wins · lower bound {percent(lower(s))}</p>)}
                    <strong>{scan.samples[side].some(s => s.count < 100) ? 'Waiting for more signals' :
                        !Number.isFinite(rates[i]) ? 'Waiting for quote' :
                        qualifies(scan.samples[side], rates[i], 1) ? 'Passes reference screen' : 'Below break-even threshold'}</strong>
                </div>)}
                <small>Each half needs 100 signals and a lower win-rate bound above break-even. Reference quotes use USD 1. Candle results can differ from actual fills.</small>
                <form onSubmit={start}>
                    <fieldset disabled={running}><label>Fixed stake {account && currency}
                        <input name='stake' type='number' required step='any' min={0} defaultValue={1} /></label></fieldset>
                    <p role='status'>{status}</p>
                    {running ? <button key='stop' type='button' disabled={submitting} className='fx-stop' onClick={() => session.current?.stop('Stopped.')}>{submitting ? 'Order submitted' : 'Stop'}</button>
                        : <button key='start' type='submit' disabled={!storage || !scan}>{account ? 'Start demo' : 'Select a demo account to start'}</button>}
                </form>
                <small>One qualifying contract per start. Stop cannot cancel a submitted order. The entire stake can be lost.</small>
            </article>
        </div>
        <Trades key={storage} storage={storage} account={account || ''} currency={currency} places={places} running={running} />
    </section>;
});
