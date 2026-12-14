import { useState } from 'react';
import { localize } from '@deriv-com/translations';
import Button from '@/components/shared_ui/button';
import { compareSettlement, type DigitEntryTrade } from '@/services/digit-entry-history';
import { DIGIT_ENTRY_CONTRACTS } from '@/services/digit-entry-rules';

type Filter = 'all' | 'win' | 'loss';

function resultLabel(trade: DigitEntryTrade) {
    if (trade.status === 'settled') {
        if (trade.profit > 0) return localize('Win');
        if (trade.profit < 0) return localize('Loss');
        return localize('Flat');
    }
    if (trade.status === 'pending') return localize('Submitted');
    if (trade.status === 'open') return localize('Open');
    if (trade.status === 'rejected') return localize('Rejected');
    return localize('Unconfirmed');
}

export default function TradeHistory({ history, onClear }: { history: DigitEntryTrade[]; onClear: () => void }) {
    const [filter, setFilter] = useState<Filter>('all');
    const [limit, setLimit] = useState(15);
    const filtered = history.filter(trade => filter === 'all' ||
        (trade.status === 'settled' && (filter === 'win' ? trade.profit > 0 : trade.profit < 0)));

    return (
        <section className='digit-entry__history' aria-labelledby='digit-entry-history-title'>
            <header className='digit-entry__history-heading'>
                <h2 id='digit-entry-history-title'>{localize('Trade history')}</h2>
                <div className='digit-entry__history-actions'>
                    {history.length > 0 && (
                    <label>
                        {localize('Result')}
                        <select value={filter} onChange={event => {
                            setFilter(event.target.value as Filter);
                            setLimit(15);
                        }}>
                            <option value='all'>{localize('All trades')}</option>
                            <option value='win'>{localize('Wins')}</option>
                            <option value='loss'>{localize('Losses')}</option>
                        </select>
                    </label>
                    )}
                    <Button type='button' secondary disabled={!history.length} onClick={() => {
                        onClear();
                        setFilter('all');
                        setLimit(15);
                    }}>{localize('Clear history')}</Button>
                </div>
            </header>
            {filtered.length > 0 ? (
                <ul className='digit-entry__trade-list'>
                    {filtered.slice(0, limit).map(trade => {
                        const timing = compareSettlement(trade.nextTick, trade.settlement);
                        return (
                            <li className='digit-entry__trade' key={trade.key}>
                                <div className='digit-entry__trade-heading'>
                                    <div>
                                        <h3>{trade.market}</h3>
                                        <span>{trade.symbol} · {localize(DIGIT_ENTRY_CONTRACTS[trade.contract])} · {new Date(trade.sentAt).toLocaleTimeString()}</span>
                                    </div>
                                    <strong className={trade.profit > 0 ? 'digit-entry__trade-win' : trade.profit < 0 ? 'digit-entry__trade-loss' : undefined}>
                                        {resultLabel(trade)}
                                    </strong>
                                </div>
                                <dl className='digit-entry__trade-details'>
                                    <div><dt>{localize('Stake')}</dt><dd>{trade.stake} {trade.currency}</dd></div>
                                    <div><dt>{localize('P/L')}</dt><dd>{trade.profit == null ? '—' : `${trade.profit > 0 ? '+' : ''}${trade.profit} ${trade.currency}`}</dd></div>
                                    <div><dt>{localize('Trigger')}</dt><dd>{trade.trigger.digit}</dd></div>
                                    <div><dt>{localize('Previous digit')}</dt><dd>{trade.previousDigit ?? '—'}</dd></div>
                                    <div><dt>{localize('Next live digit')}</dt><dd>{trade.nextTick?.digit ?? '—'}</dd></div>
                                    <div><dt>{localize('Settlement digit')}</dt><dd>{trade.settlement?.digit ?? '—'}</dd></div>
                                </dl>
                                {trade.status === 'settled' && (
                                    <p className='digit-entry__tick-note'>
                                        {timing === 'match' ? localize('Settled on the next observed tick') :
                                            timing === 'different' ? localize('Settled on a different tick') : localize('Settlement timing unverified')}
                                        {trade.contractId && ` · ${localize('Contract')} ${trade.contractId}`}
                                    </p>
                                )}
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <p className='digit-entry__history-empty'>
                    {history.length ? localize('No trades match this filter.') : localize('Trades will appear here as soon as an order is submitted.')}
                </p>
            )}
            {filtered.length > limit && (
                <Button type='button' secondary onClick={() => setLimit(value => value + 15)}>{localize('Show more trades')}</Button>
            )}
        </section>
    );
}
