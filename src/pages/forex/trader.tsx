import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getDecimalPlaces } from '@/components/shared/utils/currency/currency';
import { isProduction, WS_SERVERS } from '@/components/shared/utils/config/config';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { getRotationOrder } from '@/external/bot-skeleton/services/tradeEngine/utils/market-rotation';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { acquireAiRun } from '@/services/ai-run-lock';
import { crossed, Execution, validate, type Signal, type TradingApi } from './execution';
import { names, progress, reached, reconcile, saveContract } from './profit';
import { pairs, type describeMarket } from './use-market';

type Market = ReturnType<typeof describeMarket> & { code: string };
type Log = { key: string; account: string; text: string };

export default function Trader({ markets }: { markets: Market[] }) {
    const { authData, isAuthorized } = useApiBase();
    const { run_panel } = useStore();
    const account = isAuthorized ? authData?.loginid : '';
    const currency = authData?.currency;
    const demo = Number(authData?.is_virtual) === 1;
    const [running, setRunning] = useState(false);
    const [status, setStatus] = useState('Off · Monitoring only');
    const [log, setLog] = useState<Log[]>([]);
    const [stake, setStake] = useState('1');
    const [count, setCount] = useState('10');
    const session = useRef<(() => void) | undefined>(undefined);
    const ledgerKey = 'forex-orders-v1/' + account + '/' + currency;
    const precision = getDecimalPlaces(currency || 'USD');
    const [goals, setGoals] = useState(['', '', '']);
    const [summary, setSummary] = useState<{ values: number[]; pending: number }>();
    const [syncError, setSyncError] = useState(false);
    const activeGoals = useRef<number[]>([]);
    const ready = useRef(false);
    const signals = useRef(new Map<string, Signal>());

    useEffect(() => {
        const next = new Map<string, Signal>();
        for (const m of markets) {
            if (!m.actionable || !m.plan || !m.last || !m.snapshot) continue;
            const time = m.snapshot.updated;
            next.set(m.code, { ...m.plan, code: m.code, candle: m.last.epoch,
                expires: Math.min(time + 30000, (Math.floor(time / 60000) + 1) * 60000) });
        }
        signals.current = next;
    }, [markets]);

    function stop(reason: string) {
        session.current?.();
        session.current = undefined;
        setRunning(false);
        setStatus(reason);
    }

    useEffect(() => {
        setRunning(false);
        setStatus('Off · Monitoring only');
        return () => {
            session.current?.();
            session.current = undefined;
        };
    }, [account, currency]);

    useEffect(() => {
        ready.current = false;
        setSummary(undefined);
        setSyncError(false);
        setGoals(['', '', '']);
        if (!account || !currency) return;
        try {
            const saved = JSON.parse(localStorage.getItem(ledgerKey + '/targets') ?? 'null');
            if (saved !== null) {
                if (!Array.isArray(saved) || saved.length !== names.length ||
                    saved.some(value => typeof value !== 'string' || !Number.isFinite(Number(value)) || Number(value) < 0))
                    throw new Error('Invalid targets');
                setGoals(saved);
            }
        } catch {
            setStatus('Cannot read saved targets. Check browser storage before starting.');
            return;
        }
        let disposed = false;
        let busy = false;
        const valid = () => !disposed && authData$.getValue()?.loginid === account &&
            authData$.getValue()?.currency === currency;
        const poll = async () => {
            if (busy || !valid()) return;
            busy = true;
            try {
                await reconcile(ledgerKey, api_base.api as unknown as Parameters<typeof reconcile>[1], valid);
                if (!valid()) return;
                const next = progress(ledgerKey, precision);
                setSummary(next);
                ready.current = true;
                setSyncError(false);
                const hit = reached(next.values, activeGoals.current);
                if (session.current && hit) stop(hit + ' take profit reached. New orders stopped.');
            } catch {
                if (disposed) return;
                ready.current = false;
                setSyncError(true);
                if (session.current) stop('Unable to verify profit. Trading stopped.');
            } finally {
                busy = false;
            }
        };
        void poll();
        const timer = setInterval(poll, 5000);
        return () => { disposed = true; clearInterval(timer); };
    }, [account, currency, ledgerKey, precision]);

    function start(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (session.current || !account || !currency) return;
        if (!ready.current) return setStatus('Waiting for verified profit totals.');
        const targets = goals.map(Number);
        if (targets.some(n => !Number.isFinite(n) || n < 0 || Number(n.toFixed(precision)) !== n))
            return setStatus('Check profit targets and currency precision.');
        let blocked;
        try {
            blocked = reached(progress(ledgerKey, precision).values, targets);
        } catch {
            return setStatus('Cannot verify profit totals. Check browser storage.');
        }
        if (blocked) return setStatus(blocked + ' take profit already reached.');
        activeGoals.current = targets;
        const form = new FormData(event.currentTarget);
        const limits = { currency, stake: Number(stake), count: Number(count),
            stop: Number(form.get('stop')), target: Number(form.get('target')) };
        if (!validate(limits, getDecimalPlaces(currency))) {
            setStatus('Check currency precision and use a stop smaller than the stake.');
            return;
        }
        const api = api_base.api as unknown as TradingApi;
        const connected = () => authData$.getValue()?.loginid === account && authData$.getValue()?.currency === currency &&
            api_base.api === (api as unknown) && api_base.api?.connection?.readyState === WebSocket.OPEN &&
            !api_base.is_running && !run_panel.is_running && !run_panel.has_open_contract && !getRotationOrder(account);
        if (!connected()) return setStatus('Reconnect your account or stop the other bot first.');
        if (!demo && !window.confirm('Start real-money 100× multiplier trading on ' + account +
            ' across all 11 markets? Maximum total stake ' + (limits.count * limits.stake).toFixed(getDecimalPlaces(currency)) +
            ' ' + currency + '. Orders may overlap.')) return;
        const release = acquireAiRun();
        if (!release) return setStatus('Stop the other automated trading session first.');
        try {
            localStorage.setItem(ledgerKey + '/targets', JSON.stringify(goals));
        } catch {
            release();
            return setStatus('Unable to save targets. Check browser storage.');
        }
        const prices = new Map<string, { price: number; epoch: number }>();
        let socket: WebSocket;
        const halt = (reason: string) => { if (session.current === cleanup) stop(reason); };
        const engine = new Execution(limits, api, s => {
            const signal = signals.current.get(s.code);
            const tick = prices.get(s.code);
            return connected() && ready.current && !reached(progress(ledgerKey, precision).values, targets) &&
                !document.hidden && signal?.candle === s.candle && signal.side === s.side &&
                signal.entry === s.entry && !!tick && Date.now() - tick.epoch * 1000 < 5000 && crossed(s, tick.price);
        }, (s, message) => {
            const key = [account, s.code, s.candle].join('/');
            const text = new Date().toISOString().slice(11, 19) + ' UTC · ' + s.code + ' ' + s.side + ' · ' + message;
            setLog(old => [{ key, account, text }, ...old.filter(item => item.key !== key)].slice(0, 100));
        }, halt, s => {
            const key = 'fx-last-entry/' + account + '/' + s.code;
            if (Number(localStorage.getItem(key)) >= s.candle) return false;
            localStorage.setItem(key, String(s.candle));
            return true;
        }, id => saveContract(ledgerKey, id));
        const hidden = () => { if (document.hidden) halt('Stopped when the page was hidden.'); };
        const subscriptions = new Map<string, number>();
        const subscribe = () => {
            if (socket?.readyState !== WebSocket.OPEN) return;
            for (const code of pairs) {
                if ((subscriptions.get(code) ?? Infinity) < Date.now() || !subscriptions.has(code)) {
                    subscriptions.set(code, Infinity);
                    socket.send(JSON.stringify({ ticks: 'frx' + code, subscribe: 1 }));
                }
            }
        };
        const watch = setInterval(() => {
            if (!connected()) halt('Stopped because account or connection changed.');
            else subscribe();
        }, 1000);
        function cleanup() {
            engine.stop();
            clearInterval(watch);
            document.removeEventListener('visibilitychange', hidden);
            if (socket) {
                socket.onclose = socket.onmessage = socket.onopen = null;
                socket.close();
            }
            release();
        }
        session.current = cleanup;
        setRunning(true);
        setStatus('Connecting to breakout quotes…');
        document.addEventListener('visibilitychange', hidden);
        try {
            socket = new WebSocket((isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING).replace('https:', 'wss:'));
            socket.onclose = () => halt('Quote connection closed. Restart to resume.');
            socket.onopen = () => {
                subscribe();
                setStatus('Armed · Waiting for a qualified breakout on any market.');
            };
            socket.onmessage = event => {
                let data;
                try {
                    data = JSON.parse(event.data);
                } catch {
                    return halt('Invalid quote response.');
                }
                if (data.error) {
                    const code = data.echo_req?.ticks?.slice(3);
                    if (!code || !pairs.includes(code)) return halt('Unable to subscribe to quotes.');
                    subscriptions.set(code, Date.now() + 60000);
                    setStatus('Armed · Unavailable quotes retry every minute.');
                    return;
                }
                const tick = data.tick;
                if (!tick?.symbol?.startsWith('frx')) return;
                const code = tick.symbol.slice(3);
                const epoch = Number(tick.epoch);
                const price = Number(tick.quote);
                const age = Date.now() - epoch * 1000;
                if (!Number.isSafeInteger(epoch) || age < -1000 || age >= 5000 || !Number.isFinite(price) || price <= 0 ||
                    epoch <= (prices.get(code)?.epoch ?? 0)) return;
                prices.set(code, { price, epoch });
                const signal = signals.current.get(code);
                if (signal) void engine.trigger(signal, price);
            };
        } catch {
            halt('Unable to connect to quotes.');
        }
    }

    return <article className='fx-orders'>
        <div className='fx-row'><h3>Automatic trading</h3><strong>{account ? (demo ? 'Demo' : 'Real money') + ' · ' + account : 'Log in to trade'}</strong></div>
        <p>All 11 markets · 100× Deriv multipliers · One order per instrument per 5m signal candle. Orders may overlap.</p>
        <form onSubmit={start}>
            <fieldset disabled={running}>
                <label>Stake ({currency || 'account currency'})<input required type='number' min='0.00000001' step='any' value={stake} onChange={e => setStake(e.target.value)} /></label>
                <label>Stop loss per order<input required name='stop' type='number' min='0.00000001' step='any' defaultValue='0.50' /></label>
                <label>Take profit per order<input required name='target' type='number' min='0.00000001' step='any' defaultValue='1' /></label>
                <label>Order cap<input required type='number' min='1' max='100' step='1' value={count} onChange={e => setCount(e.target.value)} /></label>
            </fieldset>
            <h4>Take profit · UTC · {currency || 'account currency'}</h4>
            <fieldset disabled={running}>
                {names.map((name, i) => <label key={name}>{name} take profit
                    <input type='number' min='0' step='any' placeholder='Off' value={goals[i]}
                        onChange={e => setGoals(goals.map((g, j) => j === i ? e.target.value : g))} />
                    <small>Settled P/L: {summary && !syncError ? summary.values[i].toFixed(precision) : '—'}</small>
                </label>)}
            </fieldset>
            <small>Blank or zero disables a target. Weeks start Monday. Only Forex Robot contracts recorded on this browser count.
                Any reached target stops new orders. Open trades can still change profit. {summary?.pending ?? 0} pending.</small>
            {syncError && <p role='alert'>Profit verification unavailable. Retrying automatically.</p>}
            <p>Maximum session stake: {Number.isFinite(+stake * +count) && +stake * +count > 0 ? (+stake * +count).toFixed(getDecimalPlaces(currency || 'USD')) : '—'} {currency || 'account currency'}. Exits use account currency. Chart prices are estimates.</p>
            {running ? <button type='button' className='fx-stop' onClick={() => stop('Stopped · Existing contracts remain open.')}>Stop trading</button>
                : <button type='submit' disabled={!account || !currency || !summary || syncError}>Start {demo ? 'demo' : account ? 'real-money' : ''} trading</button>}
        </form>
        <p role='status'>{status}</p>
        <small>Keep this page visible. Leaving stops new orders. Manage purchased contracts in Deriv.</small>
        {log.filter(item => item.account === account).map(item => <p key={item.key}>{item.text}</p>)}
    </article>;
}
