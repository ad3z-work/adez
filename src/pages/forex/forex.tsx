import { useEffect, useState } from 'react';
import Chart from './chart';
import Trader from './trader';
import Replay from './replay';
import { periods } from './analysis';
import { describeMarket, pairs, useMarkets } from './use-market';
import './forex.scss';


const label = (code: string) => code === 'XAUUSD' ? 'XAU/USD · Gold' : code.slice(0, 3) + '/' + code.slice(3);
const time = (epoch: number) => new Date(epoch * 1000).toISOString().slice(5, 16).replace('T', ' ');

export default function Forex() {
    const [pair, setPair] = useState('XAUUSD');

    const [intervalIndex, chooseInterval] = useState(1);
    const [retry, refresh] = useState(0);
    const rows = useMarkets(pair, retry, periods[intervalIndex]);
    const [clock, setClock] = useState(0);
    useEffect(() => {
        const now = Date.now();
        const deadlines = Object.values(rows).flatMap(({ snapshot }) => snapshot?.open
            ? [snapshot.updated + 30000, (Math.floor(snapshot.updated / 60000) + 1) * 60000] : []);
        const next = Math.min(...deadlines.filter(t => t > now));
        if (!Number.isFinite(next)) return;
        const timer = setTimeout(() => setClock(Date.now()), next - now + 1);
        return () => clearTimeout(timer);
    }, [rows, clock]);
    const markets = pairs.map(code => ({ code, ...describeMarket(rows[code]) }));
    const { snapshot, error, last, analysis, result, plan, fresh, reached, actionable, status, format } =
        markets.find(item => item.code === pair)!;
    const flow = analysis?.flow;
    return <section className='fx'>
        <header>
            <div><h1>Forex Robot</h1><p>Deriv market analysis · UTC</p></div>
            <label>Instrument<select value={pair} onChange={e => setPair(e.target.value)}>
                {pairs.map(code => <option key={code} value={code}>{label(code)}</option>)}
            </select></label>
            <strong>Auto · 7 timeframes</strong>
            <button onClick={() => refresh(n => n + 1)}>Refresh all</button>
        </header>
        <article className='fx-watch'>
            <div className='fx-row'>
                <h3>All markets</h3>
                <small role='status'>{markets.filter(m => m.snapshot && !m.error).length} / {pairs.length} analysed · {markets.filter(m => m.actionable).length} setups</small>
            </div>
            <div className='fx-scroll' tabIndex={0} role='region' aria-label='All markets analysis'>
                <table>
                    <thead><tr>{['Instrument', 'Last price', 'Bull / Bear / Mixed', '5m RSI', 'Tick pressure', 'Setup', 'Entry', 'Stop', 'Target'].map(t => <th key={t}>{t}</th>)}</tr></thead>
                    <tbody>{markets.map(m => {
                        const trends = m.analysis?.rows;
                        const ticks = m.analysis?.flow;
                        return <tr key={m.code} data-selected={m.code === pair}>
                            <th scope='row'><button aria-pressed={m.code === pair} onClick={() => setPair(m.code)}>{label(m.code)}</button></th>
                            <td>{m.last ? m.format(m.last.close) : '—'}</td>
                            <td>{trends ? [1, -1, 0].map(bias => trends.filter(r => r.result && r.bias === bias).length).join(' / ') : '—'}</td>
                            <td>{m.result?.rsi.toFixed(1) ?? '—'}</td>
                            <td>{!ticks ? '—' : ticks.up === ticks.down ? 'Balanced' : ticks.up > ticks.down ? 'Buying' : 'Selling'}</td>
                            <td>{m.actionable ? m.plan.side : m.fresh ? 'Wait' : m.status}</td>
                            {[m.plan?.entry, m.plan?.stop, m.plan?.target].map((value, i) =>
                                <td key={i}>{m.actionable && value != null ? m.format(value) : '—'}</td>)}
                        </tr>;
                    })}</tbody>
                </table>
            </div>
            <small>Choose an instrument to inspect its chart. Closed markets show historical readings.</small>
        </article>
        <Trader markets={markets} />
        {snapshot && <Replay key={pair} code={pair} pip={snapshot.pip} />}
        {error && <p role='alert'>{error} Retrying automatically.</p>}
        {!snapshot && !error && <p role='status'>Loading {label(pair)} candles…</p>}
        {snapshot && last && <>
            <div className='fx-grid'>
                <Chart index={intervalIndex} choose={chooseInterval} frames={snapshot.frames} pip={snapshot.pip} instrument={label(pair)}
                    status={status} analysis={analysis} plan={actionable ? plan : null} />
                <article>
                    <div className='fx-row'><strong>5m trade setup</strong><small>Indicative levels</small></div>
                    <h2>{actionable ? plan.side + ' breakout' : 'Wait'}</h2>
                    <p>{!fresh ? 'Live entries paused. Showing the last available market data.'
                        : !result ? 'Waiting for 50 complete candles.'
                        : analysis.reason ? analysis.reason
                        : reached ? 'Price already crossed the trigger. Wait for the next candle.'
                        : !actionable ? 'Waiting for consecutive price data.'
                        : 'Conditional trigger beyond the 20-candle range. Reassess when this candle closes.'}</p>
                    {result && <dl>
                        <div><dt>Entry trigger</dt><dd>{actionable ? format(plan.entry) : '—'}</dd></div>
                        <div><dt>Stop loss</dt><dd>{actionable ? format(plan.stop) : '—'}</dd></div>
                        <div><dt>Take profit</dt><dd>{actionable ? format(plan.target) : '—'}</dd></div>
                        <div><dt>Support</dt><dd>{format(result.support)}</dd></div>
                        <div><dt>Resistance</dt><dd>{format(result.resistance)}</dd></div>
                    </dl>}
                </article>
            </div>
            {result && <article className='fx-metrics'>
                <div><small>Potential demand · 5m</small>
                    <strong>{format(result.support)} – {format(result.support + analysis.base.width)}</strong>
                    <p>{analysis.base.demand} distinct support tests</p></div>
                <div><small>Potential supply · 5m</small>
                    <strong>{format(result.resistance - analysis.base.width)} – {format(result.resistance)}</strong>
                    <p>{analysis.base.supply} distinct resistance tests</p></div>
                <div><small>Tick volume · {flow ? time(analysis.flowEnd - 60) + ' UTC' : 'Last full minute'}</small>
                    <strong>{flow ? flow.count + ' quotes · ' + flow.ratio.toFixed(2) + '× average' : 'Unavailable'}</strong>
                    <p>{flow ? flow.up + ' upticks / ' + flow.down + ' downticks · ' +
                        (flow.up > flow.down ? 'Buying pressure' : flow.up < flow.down ? 'Selling pressure' : 'Balanced')
                        : 'No recent comparison window'}</p></div>
            </article>}
            <article className='fx-breakdown'>
                <h3>Market direction</h3>
                <p>{analysis.rows.filter(r => r.bias === 1).length} bullish · {analysis.rows.filter(r => r.bias === -1).length} bearish · Completed candles only</p>
                <div className='fx-scroll' tabIndex={0} role='region' aria-label='Timeframe comparison'>
                    <table>
                        <thead><tr>{['Frame', 'Trend', 'Structure', 'RSI', 'ATR', 'Support', 'Resistance'].map(text =>
                            <th key={text}>{text}</th>)}</tr></thead>
                        <tbody>{analysis.rows.map(row => <tr key={row.label}>
                            <th scope='row'>{row.label}</th>
                            <td data-bias={row.bias}>{!row.result ? 'Waiting' : row.bias > 0 ? 'Bullish' : row.bias < 0 ? 'Bearish' : 'Mixed'}</td>
                            <td>{!row.result ? '—' : row.structure > 0 ? 'Higher highs & lows' : row.structure < 0 ? 'Lower highs & lows' : 'Range / mixed'}</td>
                            <td>{row.result?.rsi.toFixed(1) ?? '—'}</td>
                            {[row.result?.atr, row.result?.support, row.result?.resistance].map((value, i) =>
                                <td key={i}>{value == null ? '—' : format(value)}</td>)}
                        </tr>)}</tbody>
                    </table>
                </div>
                <p>Zones and pressure are price-based estimates. Deriv quotes do not reveal actual orders or traded volume.</p>
            </article>
            <details><summary>How the levels are calculated</summary>
                <p>At least five trends must agree. The 1h, 4h and daily trends cannot oppose the setup. Five-minute highs and lows must move together across two successive ten-bar windows.</p>
                <p>Zones extend a quarter of the average range from support and resistance, at least one price increment. Two separate tests are required at the breakout level. The last full minute must have at least average quote activity versus the prior ten minutes and more price moves in the setup direction.</p>
                <p>Only completed candles inform the setup. Long requires close above EMA 20 above EMA 50 and RSI from 55 to below 75. Short requires the reverse trend and RSI above 25 through 45. RSI and true range use simple 14-period averages.</p>
                <p>The trigger is one price increment outside the last 20 candles. The stop is 1.5 average ranges away, rounded up. The target is twice that distance. Prices refresh every 15 seconds while open. Spreads, slippage and news can change outcomes. Trading is off until you explicitly start it.</p>
            </details>
        </>}
    </section>;
}
