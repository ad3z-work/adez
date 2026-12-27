import { useEffect, useRef, useState } from 'react';
import { backtest } from './backtest';

const date = (time: number) => new Date(time * 1000).toISOString().slice(0, 16).replace('T', ' ');

export default function Replay({ code, pip }: { code: string; pip: number }) {
    const [count, select] = useState(72);
    const [step, update] = useState<number | null>(null);
    const [result, show] = useState<Awaited<ReturnType<typeof backtest>>>();
    const [error, warn] = useState('');
    const controller = useRef<AbortController | null>(null);
    useEffect(() => () => controller.current?.abort(), []);
    async function run() {
        if (controller.current) return;
        const job = new AbortController();
        controller.current = job;
        update(0);
        show(undefined);
        warn('');
        try {
            const data = await backtest(code, pip, count, job.signal, update);
            if (!job.signal.aborted) show(data);
        } catch (err) {
            if (!job.signal.aborted) warn(err instanceof Error ? err.message : 'Backtest failed.');
        } finally {
            controller.current = null;
            update(null);
        }
    }
    const trades = result?.trades ?? [];
    const wins = trades.filter(t => t.outcome === 'Win').length;
    const losses = trades.filter(t => t.outcome === 'Loss').length;
    const closed = wins + losses;
    return <article className='fx-orders'>
        <div className='fx-row'>
            <h3>Backtest · {code}</h3>
            <label>Completed 5m candles
                <select disabled={step !== null} value={count} onChange={e => { select(Number(e.target.value)); show(undefined); }}>
                    {[24, 72, 144, 288].map(n => <option key={n}>{n}</option>)}
                </select>
            </label>
            {step === null ? <button onClick={run}>Run backtest</button> :
                <button onClick={() => controller.current?.abort()}>Cancel · {step}/{count}</button>}
        </div>
        <p>Historical simulation only. No orders sent. Uses all seven timeframes and tick pressure at the first breakout.</p>
        {error && <p role='alert'>{error}</p>}
        {result && <div role='status'>
            <p>{date(result.start)} – {date(result.end)} UTC · {result.tested} candles · {result.skipped} excluded for data gaps</p>
            <strong>{trades.length} trades · {wins} wins · {losses} losses · {trades.length - closed} open ·
                Win rate {closed ? (100 * wins / closed).toFixed(1) + '%' : '—'} · Net {wins * 2 - losses}R</strong>
            <div className='fx-scroll'><table><thead><tr><th>UTC</th><th>Side</th><th>Trigger</th><th>Result</th></tr></thead>
                <tbody>{trades.map(t => <tr key={t.time}><td>{date(t.time)}</td><td>{t.side}</td>
                    <td>{t.entry.toFixed(Math.max(0, Math.round(-Math.log10(pip))))}</td><td>{t.outcome}</td></tr>)}</tbody>
            </table></div>
        </div>}
        <small>1R = chart stop distance. Assumes trigger-price fills and 2R targets before fees, spreads or slippage. Later candles hitting both exits count as losses. Open trades excluded. This tests chart signals, not exact multiplier returns.</small>
    </article>;
}
