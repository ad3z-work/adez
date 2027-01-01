import { memo, useEffect, useMemo, useState } from 'react';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import type { Broker } from './engine';
import { change, clearTrades, readHistory, recover } from './history';
import { summarize } from './metrics';
import './transactions.scss';

const clock = (t?: number) => t ? new Date(t * 1000).toISOString().slice(11, 19) : '—';
const size = 10;

function Trades({ account, storage, places, currency, running }: {
    account: string; storage: string; places: number; currency: string; running: boolean;
}) {
    const [{ rows, saved }, update] = useState(() => readHistory(storage));
    const [selection, select] = useState<Set<number>>();
    const [notice, notify] = useState('');
    const [expanded, expand] = useState(false);
    const [market, setMarket] = useState('');
    const [date, setDate] = useState('');
    const [query, search] = useState('');
    const markets = useMemo(() => Array.from(new Set(rows.map(t => t.market))), [rows]);
    const visible = useMemo(() => rows.filter(t => (!market || t.market === market) &&
        (!date || new Date(t.time * 1000).toISOString().startsWith(date)) &&
        String(t.id).includes(query.trim().replace(/^#/, ''))), [rows, market, date, query]);
    const completed = visible.filter(t => t.profit !== undefined);
    const stats = useMemo(() => summarize(visible, places), [visible, places]);
    const money = (n: number) => n.toFixed(places);
    const fields = [
        ['Total profit / loss', money(stats.net)], ['Highest stake', visible.length ? money(stats.highest) : '—'],
        ['Highest Martingale level', stats.highLevel < 0 ? '—' : stats.highLevel], ['Win rate', stats.rate],
        ['Trades', visible.length], ['Won / lost', stats.wins + ' / ' + stats.lost], ['Break-even', stats.even],
        ['Unsettled', stats.open], ['Total stake', money(stats.stake)], ['Unsettled stake', money(stats.openStake)],
        ['Settled payout', money(stats.payout)], ['Return on stake', stats.roi], ['Gross profit', money(stats.gross)],
        ['Gross loss', money(stats.losses)], ['Largest win', money(stats.best)], ['Largest loss', money(stats.worst)],
        ['Longest win streak', stats.mostWins], ['Longest loss streak', stats.mostLosses],
        ['Maximum drawdown', money(stats.drawdown)],
    ];
    function resetPage() {
        go(0);
        select(undefined);
        notify('');
    }
    function confirmClear() {
        if (!selection) return;
        try {
            const count = clearTrades(storage, selection);
            notify(count === 1 ? 'Cleared 1 completed trade.' : 'Cleared ' + count + ' completed trades.');
            go(0);
        } catch {
            notify('Unable to clear trades. Check browser storage and try again.');
        }
        select(undefined);
    }
    const [page, go] = useState(0);
    const [failed, warn] = useState(false);
    useEffect(() => {
        const refresh = () => update(readHistory(storage));
        refresh();
        window.addEventListener(change, refresh);
        window.addEventListener('storage', refresh);
        return () => {
            window.removeEventListener(change, refresh);
            window.removeEventListener('storage', refresh);
        };
    }, [storage]);
    const pending = rows.some(t => t.profit === undefined);
    useEffect(() => {
        if (!pending || running || !account) return;
        let active = true;
        let timer: ReturnType<typeof setTimeout>;
        const valid = () => active && authData$.getValue()?.loginid === account;
        async function sync() {
            try {
                await recover(storage, api_base.api as unknown as Broker, valid);
                if (active) warn(false);
            } catch {
                if (active) warn(true);
            }
            if (active) timer = setTimeout(sync, 5000);
        }
        void sync();
        return () => { active = false; clearTimeout(timer); };
    }, [account, pending, running, storage]);
    const pages = Math.ceil(visible.length / size);
    const current = Math.min(page, Math.max(0, pages - 1));
    return <article className='rf-transactions fx-orders'>
        <div className='fx-row'>
            <h2>Transactions</h2>
            <small>{account ? account + ' · ' + currency : 'Account history'} · UTC</small>
            <button type='button' aria-expanded={expanded} onClick={() => {
                if (expanded) { setMarket(''); setDate(''); search(''); resetPage(); }
                expand(!expanded);
            }}>{expanded ? 'Close report' : 'Full report'}</button>
        </div>
        {expanded && <fieldset>
            <label>Market<select value={market} onChange={e => { setMarket(e.target.value); resetPage(); }}>
                <option value=''>All markets</option>
                {markets.map(name => <option key={name}>{name}</option>)}
            </select></label>
            <label>Candle date (UTC)<input type='date' value={date} onChange={e => { setDate(e.target.value); resetPage(); }} /></label>
            <label>Contract ID<input type='search' value={query} onChange={e => { search(e.target.value); resetPage(); }} /></label>
            <button type='button' onClick={() => { setMarket(''); setDate(''); search(''); resetPage(); }}>Reset filters</button>
        </fieldset>}
        <dl className='rf-stats'>
            {fields.slice(0, expanded ? fields.length : 4).map(([title, value], index) =>
                <div key={title}><dt>{title}</dt><dd data-sign={index === 0 ? Math.sign(stats.net) : undefined}>{value}</dd></div>)}
        </dl>
        {expanded && <p>Totals reflect filtered trades across all pages. Profit and return use settled trades only.
            Win rate excludes break-even results. Level 0 is the base stake.
            {stats.missing > 0 && ' Level unavailable for ' + stats.missing + ' older trades.'}</p>}
        <div className='fx-row'>
            {selection ? <>
                <span>Clear {selection.size} completed {selection.size === 1 ? 'trade' : 'trades'} from this browser? Open trades and session totals stay unchanged.</span>
                <button type='button' onClick={() => select(undefined)}>Cancel</button>
                <button type='button' onClick={confirmClear}>Confirm clear</button>
            </> : <>
                <span role='status'>{notice || visible.length + ' of ' + rows.length + ' trades'}</span>
                <button type='button' disabled={!completed.length} onClick={() => {
                    notify('');
                    select(new Set(completed.map(t => t.id)));
                }}>Clear trades</button>
            </>}
        </div>
        {!saved && <p role='alert'>Browser storage unavailable. New trades are visible only until reload.</p>}
        {failed && pending && <p role='alert'>Settlement unavailable. Retrying…</p>}
        {!visible.length && rows.length ? <p>No trades match these filters.</p> : !rows.length ? <p>{account ? 'Confirmed purchases will appear here immediately.' : 'Log in to see your trades.'}</p> :
            <div className='fx-scroll' style={{ maxHeight: expanded ? '50rem' : '26rem' }} tabIndex={0}>
                <table><thead><tr>{['Result', 'P/L', 'Market', 'Side', 'Stake', 'Level', 'Payout', 'Candle UTC', 'Entry tick', 'Exit tick', 'Contract',
                    'Entry price', 'Exit price', 'Base stake', 'Multiplier', 'Mode'].map(h =>
                    <th key={h}>{h}</th>)}</tr></thead><tbody>
                    {visible.slice(current * size, (current + 1) * size).map(t => <tr key={t.id}>
                        <td data-sign={Math.sign(t.profit ?? 0)}><strong>{t.profit === undefined ? Date.now() >= (t.time + (t.interval ?? 60)) * 1000 ? 'Settling' : 'Open'
                            : t.profit > 0 ? 'Won' : t.profit < 0 ? 'Lost' : 'Even'}</strong></td>
                        <td data-sign={Math.sign(t.profit ?? 0)}>{t.profit === undefined ? '—' : (t.profit > 0 ? '+' : '') + t.profit.toFixed(places)}</td>
                        <td>{t.market}</td><td>{t.side}</td><td>{t.stake.toFixed(places)}</td>
                        <td>{t.level ?? '—'}</td><td>{t.profit === undefined ? '—' : money(t.stake + t.profit)}</td>
                        <td>{new Date(t.time * 1000).toISOString().slice(0, 16).replace('T', ' ')}</td>
                        <td>{clock(t.entry)}</td><td>{clock(t.exit)}
                            {t.interval === 300 && t.brokerExpiry && t.brokerExpiry !== t.time + 300 &&
                                <small> · Broker expiry {clock(t.brokerExpiry)}</small>}</td><td>#{t.id}</td>
                        <td>{t.entryPrice ?? '—'}</td><td>{t.exitPrice ?? '—'}</td>
                        <td>{t.base?.toFixed(places) ?? '—'}</td><td>{t.multiplier ? t.multiplier + '×' : '—'}</td>
                        <td>{t.mode ?? '—'}</td>
                    </tr>)}
                </tbody></table>
            </div>}
        {pages > 1 && <div className='fx-row'>
            <button disabled={!current} onClick={() => go(current - 1)}>Newer</button>
            <span>Page {current + 1} of {pages}</span>
            <button disabled={current + 1 >= pages} onClick={() => go(current + 1)}>Older</button>
        </div>}
        <small>Bot purchases recorded on this browser across sessions. Times in UTC.</small>
    </article>;
}

export default memo(Trades);
