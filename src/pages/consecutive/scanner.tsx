import { memo, useEffect, useState } from 'react';
import { type ScannerMarket, watchConsecutivePreview } from '@/services/consecutive-preview';
import {
    getScannerSignals,
    type ScannerProgress,
    type ScannerSettings,
    type ScannerSignal,
} from '@/services/consecutive-scanner';
import type { DigitEntryState } from '@/services/digit-entry.service';
import {
    DIGIT_ENTRY_CONTRACTS,
    type DigitContract,
    matchesDigitContract,
    MAX_PARITY_STREAK,
} from '@/services/digit-entry-rules';
import type { HedgeMarket } from '@/services/hedging-rules';
import { STALE_QUOTE_TIMEOUT } from '@/services/market-tick-streams';
import { localize } from '@deriv-com/translations';
import { Icon } from './icons';

const emptyDigits: readonly number[] = [];
const types = Object.keys(DIGIT_ENTRY_CONTRACTS) as DigitContract[];
const nameOf = (contract: DigitContract) => localize(DIGIT_ENTRY_CONTRACTS[contract]);

function DigitTrail({ digits, count }: { digits: readonly number[]; count: number }) {
    return (
        <span className='cs-digits' aria-label={localize('Recent digits, latest on the right')}>
            {digits.map((digit, index) => (
                <span
                    key={index}
                    style={index ? undefined : { gridColumnStart: MAX_PARITY_STREAK - digits.length + 1 }}
                    className={index >= digits.length - count ? 'cs-match' : ''}
                >
                    {digit}
                </span>
            ))}
        </span>
    );
}

function Streak({ signal, target }: { signal: ScannerSignal; target: number }) {
    return (
        <span className='cs-streak' data-ready={signal.count >= target}>
            <span>
                {nameOf(signal.signal)}{' '}
                <b>
                    {signal.count}/{target}
                </b>
            </span>
            <span className='cs-meter' aria-hidden='true'>
                {Array.from({ length: target }, (_, index) => (
                    <i key={index} data-on={index < signal.count} />
                ))}
            </span>
        </span>
    );
}

type RowProps = {
    market: HedgeMarket;
    digits: readonly number[];
    progress?: ScannerProgress;
    updated?: number;
    unavailable: boolean;
    strategy: ScannerSettings;
    active?: string;
};

const ScannerRow = memo(function ScannerRow({
    market,
    digits,
    progress,
    updated,
    unavailable,
    strategy,
    active,
}: RowProps) {
    const [expanded, setExpanded] = useState(false);
    const target = strategy.streakLength;
    const signals = strategy.skipStreak ? [] : getScannerSignals(digits, strategy, progress);
    const count = Math.max(0, ...signals.map(signal => signal.count));
    const qualified = signals.filter(signal => signal.count >= target);
    const locked = Boolean(active && active !== market.symbol);
    const isActive = active === market.symbol;
    const stage = !digits.length
        ? 'offline'
        : strategy.skipStreak || qualified.length
          ? 'ready'
          : count > 0 && count === target - 1
            ? 'near'
            : 'watch';
    const status =
        stage === 'offline'
            ? unavailable
                ? localize('Delayed')
                : localize('Waiting')
            : stage === 'near'
              ? localize('1 away')
              : stage === 'ready'
                ? strategy.skipStreak ? (locked ? localize('Standby') : localize('No filter')) : qualified.map(signal => nameOf(signal.contract)).join(' + ')
                : localize('Watching');
    const fast = market.symbol.startsWith('1HZ');
    return (
        <li className='cs-row' data-active={isActive}>
            <button
                type='button'
                className='cs-row-grid cs-row-button'
                aria-expanded={expanded}
                onClick={() => setExpanded(value => !value)}
            >
                <span className='cs-instrument' title={market.name}>
                    <strong>{market.name.replace(/\s*(?:\(1s\)\s*)?Index$/i, '')}</strong>
                    <span className='cs-speed'>{fast ? '1s' : '2s'}</span>
                    {isActive && <span className='cs-active'>{localize('Trading')}</span>}
                </span>
                {digits.length ? (
                    <DigitTrail digits={digits} count={count} />
                ) : (
                    <span className='cs-waiting'>
                        {unavailable ? localize('Reconnecting…') : localize('Waiting for ticks…')}
                    </span>
                )}
                <span className='cs-progress'>
                    {signals.map(signal => (
                        <Streak key={signal.signal} signal={signal} target={target} />
                    ))}
                    {!signals.length && '—'}
                </span>
                <span className='cs-outcome'>
                    <span className='cs-signal' data-stage={stage}>
                        {stage === 'ready' && <Icon name='check' size={14} />}
                        {status}
                    </span>
                    {locked && qualified.length > 0 && <small>{localize('Other market active')}</small>}
                </span>
                <Icon name='chevron' size={16} />
            </button>
            {expanded && (
                <div className='cs-inspect'>
                    {digits.length ? (
                        <>
                            <div className='cs-inspect-title'>
                                <strong>{market.symbol}</strong>
                                {updated && (
                                    <span>
                                        {localize('Received')} {new Date(updated).toLocaleTimeString()}
                                    </span>
                                )}
                            </div>
                            <dl>
                                {types.map(type => {
                                    let run = 0;
                                    for (
                                        let i = digits.length - 1;
                                        i >= 0 && matchesDigitContract(type, digits[i]);
                                        i--
                                    )
                                        run++;
                                    return (
                                        <div key={type}>
                                            <dt>{nameOf(type)}</dt>
                                            <dd>
                                                {run}
                                                {run === MAX_PARITY_STREAK && '+'}
                                            </dd>
                                        </div>
                                    );
                                })}
                            </dl>
                            <p>
                                {localize(
                                    'Current streaks in the visible digits. The bot counts fresh ticks from its start or last reset.'
                                )}
                            </p>
                        </>
                    ) : (
                        <p>{localize('Streaks will appear when this market receives fresh ticks.')}</p>
                    )}
                </div>
            )}
        </li>
    );
});

type Props = {
    markets: readonly HedgeMarket[];
    symbols: readonly string[];
    strategy: ScannerSettings;
    session: DigitEntryState;
    error: string;
    retry: () => void;
};

type FeedMarket = Pick<
    DigitEntryState['markets'][number],
    'symbol' | 'digits' | 'progress' | 'unavailable' | 'updated'
>;

export default function Scanner({ markets, symbols, strategy, session, error, retry }: Props) {
    const [preview, setPreview] = useState<readonly ScannerMarket[]>([]);
    const [attempt, setAttempt] = useState(0);
    const running = session.running;
    const previewSymbols = running ? null : symbols;
    useEffect(() => {
        setPreview([]);
        if (previewSymbols?.length) return watchConsecutivePreview(previewSymbols, setPreview);
    }, [previewSymbols, attempt]);

    const source: readonly FeedMarket[] = running ? session.markets : preview;
    const bySymbol = new Map(source.map(item => [item.symbol, item]));
    const now = Date.now();
    const rows = markets.map(market => {
        const item = bySymbol.get(market.symbol);
        const unavailable = Boolean(item?.unavailable || (item?.updated && now - item.updated >= STALE_QUOTE_TIMEOUT));
        const digits = unavailable ? emptyDigits : (item?.digits ?? emptyDigits);
        return { market, digits, updated: item?.updated, progress: item?.progress, unavailable };
    });
    const live = rows.filter(row => row.digits.length).length;
    const delayed = rows.filter(row => row.unavailable).length;
    const range = strategy.bothBarriers || ['DIGITOVER', 'DIGITUNDER'].includes(strategy.contract);
    const watch = strategy.allContracts
        ? localize('Parity and range')
        : strategy.bothParities || strategy.bothBarriers
          ? range
              ? localize('Over 4 or Under 5')
              : localize('Even or Odd')
          : nameOf(strategy.contract);
    return (
        <section className='cs-scanner' aria-label={localize('Live consecutive digit scanner')}>
            <div className='cs-feed'>
                <span className='cs-feed-status' data-live={live > 0} role='status'>
                    <i />
                    {live
                        ? localize('{{live}} of {{total}} live', { live, total: markets.length })
                        : error
                          ? localize('Feed unavailable')
                          : delayed
                            ? localize('Reconnecting…')
                            : localize('Connecting…')}
                </span>
                <span className='cs-criteria'>
                    {watch} · {strategy.skipStreak ? localize('Continuous') : <>{strategy.streakLength}{' '}
                    {strategy.streakLength === 1 ? localize('digit') : localize('digits')} ·{' '}
                    {strategy.reverseStreak ? localize('Reverse') : localize('Continue')}</>}
                </span>
            </div>
            {error && !running ? (
                <div className='cs-notice' role='alert'>
                    <span>{error}</span>
                    <button className='cs-button' type='button' onClick={retry}>
                        {localize('Retry')}
                    </button>
                </div>
            ) : !rows.length ? (
                <p className='cs-empty'>{localize('Loading Volatility markets…')}</p>
            ) : (
                <>
                    {delayed === rows.length && !running && (
                        <div className='cs-notice'>
                            <span role='status'>{localize('The market feed is reconnecting automatically.')}</span>
                            <button className='cs-button' type='button' onClick={() => setAttempt(value => value + 1)}>
                                {localize('Retry now')}
                            </button>
                        </div>
                    )}
                    <div className='cs-row-grid cs-labels' aria-hidden='true'>
                        <span>{localize('Market')}</span>
                        <span>
                            {localize('Recent digits')} <Icon name='arrow' size={13} />
                        </span>
                        <span>{localize('Streak')}</span>
                        <span>{localize('Signal')}</span>
                    </div>
                    <ul className='cs-rows'>
                        {rows.map(row => (
                            <ScannerRow
                                key={row.market.symbol}
                                {...row}
                                strategy={strategy}
                                active={running ? session.activeMarket : undefined}
                            />
                        ))}
                    </ul>
                    <div className='cs-footnote'>
                        <Icon name='info' size={16} />
                        <p>
                            {localize('The newest digit is on the right. Select a market row to see all four streaks.')}
                            {!running && ' ' + localize('Preview signals never place orders.')}
                        </p>
                    </div>
                </>
            )}
        </section>
    );
}
