import { memo, useId, useState } from 'react';
import type { MarketTick } from '@/services/ai-market-analysis';
import type { StepFlowState } from '@/services/step-flow.service';
import { STEP_FLOW_MOVES } from '@/services/step-flow-signal';

export const tickTime = (epoch: number) => new Date(epoch * 1000).toISOString().slice(11, 19);

export function Arrow({ up }: { up: boolean }) {
    return (
        <svg
            viewBox='0 0 20 20'
            width='18'
            height='18'
            fill='none'
            stroke='currentColor'
            strokeWidth='2'
            strokeLinecap='round'
            strokeLinejoin='round'
            aria-hidden='true'
        >
            <path d={up ? 'M4 16 16 4M5 4h11v11' : 'M4 4l12 12M5 16h11V5'} />
        </svg>
    );
}

const Plot = memo(function Plot({ ticks, count }: { ticks: MarketTick[]; count: number }) {
    const id = useId();
    const last = ticks[ticks.length - 1];
    if (!last || ticks.length < 2) return <div className='sf-plot sf-center'>Waiting for prices from Deriv…</div>;
    const points = ticks.filter(tick => tick.epoch > last.epoch - count);
    const low = Math.min(...points.map(tick => tick.quote));
    const high = Math.max(...points.map(tick => tick.quote));
    const x = (tick: MarketTick) => 992 - ((last.epoch - tick.epoch) * 984) / (count - 1);
    const y = (tick: MarketTick) => (high === low ? 100 : 12 + ((high - tick.quote) * 176) / (high - low));
    const lines: MarketTick[][] = [];
    for (const tick of points) {
        const segment = lines[lines.length - 1];
        if (!segment || segment[segment.length - 1].epoch !== tick.epoch - 1) lines.push([]);
        lines[lines.length - 1].push(tick);
    }
    return (
        <div
            className='sf-plot'
            role='img'
            aria-label={`Last ${count} seconds, low ${low}, high ${high}, latest ${last.quote}.`}
        >
            <div className='sf-graph'>
                <svg viewBox='0 0 1000 200' preserveAspectRatio='none' aria-hidden='true'>
                    <defs>
                        <linearGradient id={id} x1='0' y1='0' x2='0' y2='1'>
                            <stop offset='0%' stopColor='currentColor' stopOpacity='.2' />
                            <stop offset='100%' stopColor='currentColor' stopOpacity='.01' />
                        </linearGradient>
                    </defs>
                    {[12, 56, 100, 144, 188].map(row => (
                        <path
                            key={row}
                            d={`M0 ${row}H1000`}
                            stroke='var(--sf-line)'
                            vectorEffect='non-scaling-stroke'
                        />
                    ))}
                    {lines.map(line => {
                        const d = line.map((tick, i) => `${i ? 'L' : 'M'}${x(tick)},${y(tick)}`).join(' ');
                        return (
                            <g key={line[0].epoch}>
                                <path d={`${d} V200 H${x(line[0])} Z`} fill={`url(#${id})`} />
                                <path
                                    d={d}
                                    fill='none'
                                    stroke='currentColor'
                                    strokeWidth='2.25'
                                    strokeLinejoin='round'
                                    vectorEffect='non-scaling-stroke'
                                />
                            </g>
                        );
                    })}
                    <path
                        d={`M0 ${y(last)}H1000`}
                        stroke='currentColor'
                        strokeDasharray='4 5'
                        opacity='.5'
                        vectorEffect='non-scaling-stroke'
                    />
                </svg>
                <i style={{ top: y(last) / 2 + '%' }} />
                <div className='sf-times'>
                    {[count - 1, Math.floor(count / 2), 0].map(offset => (
                        <span key={offset}>{tickTime(last.epoch - offset)}</span>
                    ))}
                </div>
            </div>
            <aside aria-hidden='true'>
                <span>{high.toFixed(1)}</span>
                <span>{((high + low) / 2).toFixed(1)}</span>
                <span>{low.toFixed(1)}</span>
            </aside>
        </div>
    );
});

export function TickChart({ ticks, feed, signal }: Pick<StepFlowState, 'ticks' | 'feed' | 'signal'>) {
    const [seconds, setSeconds] = useState(60);
    const last = ticks[ticks.length - 1];
    const latest = ticks.slice(-(STEP_FLOW_MOVES + 1));
    const live = feed === 'live';
    const bias = live ? signal?.direction : null;
    const moves = signal?.moves ?? 0;
    return (
        <section className='sf-panel sf-market' aria-label='Market analysis'>
            <div className='sf-row'>
                <div>
                    <div className='sf-caption'>
                        Last price <span>·</span> {last ? tickTime(last.epoch) + ' UTC' : 'UTC'}
                    </div>
                    <strong className='sf-price'>{last?.quote.toFixed(1) ?? '—'}</strong>
                </div>
                <div role='group' aria-label='Chart interval' className='sf-switcher'>
                    {[15, 30, 60].map(value => (
                        <button
                            type='button'
                            key={value}
                            aria-pressed={value === seconds}
                            onClick={() => setSeconds(value)}
                        >
                            {value}s
                        </button>
                    ))}
                </div>
            </div>
            <Plot ticks={ticks} count={seconds} />
            <div className='sf-row sf-trend'>
                <h2>Last 12 moves</h2>
                <div className='sf-counts'>
                    <span className='sf-up'>{signal?.up ?? 0} up</span>
                    <span className='sf-down'>{signal?.down ?? 0} down</span>
                </div>
            </div>
            <ol className='sf-tape' aria-label='Tick movements, oldest first'>
                {Array.from({ length: STEP_FLOW_MOVES }, (_, i) => {
                    const index = latest.length - STEP_FLOW_MOVES + i;
                    if (i < STEP_FLOW_MOVES - moves || index < 1)
                        return (
                            <li key={i} aria-label='No continuous data'>
                                —
                            </li>
                        );
                    const up = latest[index].quote > latest[index - 1].quote;
                    const label =
                        (up ? 'Up' : 'Down') +
                        ' · ' +
                        latest[index].quote.toFixed(1) +
                        ' · ' +
                        tickTime(latest[index].epoch);
                    return (
                        <li key={i} title={label} aria-label={label} className={up ? 'sf-up' : 'sf-down'}>
                            <Arrow up={up} />
                        </li>
                    );
                })}
            </ol>
            <div className='sf-signal'>
                <strong className={bias === 'CALL' ? 'sf-up' : bias ? 'sf-down' : ''}>
                    {bias && <Arrow up={bias === 'CALL'} />}
                    {bias === 'CALL' ? 'Rise' : bias ? 'Fall' : 'Wait'}
                </strong>
                <span>
                    {live
                        ? signal?.reason
                        : feed === 'stale'
                          ? 'Waiting for a fresh price from Deriv'
                          : 'Connecting to the tick feed'}
                </span>
            </div>
            <details>
                <summary>How signals work</summary>
                <p>
                    A one-tick Rise or Fall needs 8 of the last 12 moves, 3 of the last 4 and both latest moves in the
                    same direction. Gaps restart the count. The chart interval only changes the view.
                </p>
                <p>
                    Each order requires a fresh quote with at least 85% net payout on a win. This checks price, not the
                    chance of winning. Trading may skip a signal if the next tick arrives before the quote.
                </p>
            </details>
        </section>
    );
}
