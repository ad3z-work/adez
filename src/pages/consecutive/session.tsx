import type { DigitEntryState } from '@/services/digit-entry.service';
import { localize } from '@deriv-com/translations';
import { Icon } from './icons';

const blockedLabels = {
    activeOrder: 'Another order or market is active',
    unconfirmedOrder: 'Unconfirmed purchase',
    cooldown: 'Rate limit or cooldown',
    connection: 'Trading connection unavailable',
    riskLimit: 'Stop-loss budget',
    sendFailed: 'Order could not be sent',
} as const;

function amount(value: number, currency?: string) {
    return (
        <>
            {value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 8 })}{' '}
            <small>{currency}</small>
        </>
    );
}

export function SessionSummary({ state, currency }: { state: DigitEntryState; currency?: string }) {
    const { wins, lostTrades, trades, profit, largestStake, outstandingStake, openOrders } = state;
    return (
        <>
            <dl className='cs-panel cs-summary' aria-label={localize('Session summary')}>
                <div>
                    <dt>
                        <Icon name='wallet' size={16} />
                        {localize('Confirmed P/L')}
                    </dt>
                    <dd className={profit > 0 ? 'cs-positive' : profit < 0 ? 'cs-negative' : ''}>
                        {profit > 0 && '+'}
                        {amount(profit, currency)}
                    </dd>
                </div>
                <div>
                    <dt>{localize('Settled trades')}</dt>
                    <dd>{trades}</dd>
                </div>
                <div>
                    <dt>{localize('Wins / Losses')}</dt>
                    <dd>
                        <span className='cs-positive'>{wins}</span> <i>/</i>{' '}
                        <span className='cs-negative'>{lostTrades}</span>
                    </dd>
                </div>
                <div>
                    <dt>{localize('Largest stake')}</dt>
                    <dd>{largestStake ? amount(largestStake, currency) : '—'}</dd>
                </div>
                <div>
                    <dt>{localize('Open orders')}</dt>
                    <dd>{openOrders ?? 0}</dd>
                </div>
                <div>
                    <dt>{localize('Open stake')}</dt>
                    <dd>{amount(outstandingStake ?? 0, currency)}</dd>
                </div>
            </dl>
            {(state.running || Boolean(openOrders)) && (
                <p className='cs-status' aria-label={localize('Live risk estimate')}>
                    {localize('Live estimate')}: <strong>{amount(state.liveProfit ?? profit, currency)}</strong>
                    {' · '}
                    {localize('Worst-case P/L')}: <strong>{amount(state.riskFloor ?? profit, currency)}</strong>
                    {' · '}
                    {localize('Estimates may change when Deriv settles the contracts.')}
                    {Boolean(state.unpricedOrders) && (
                        <>
                            {' '}
                            {localize('Awaiting outcome or payout')}: {state.unpricedOrders}.{' '}
                            {localize('Profit is not included for these orders.')}
                        </>
                    )}
                </p>
            )}
        </>
    );
}

export function SessionDetails({ state }: { state: DigitEntryState }) {
    const blocked = state.entryMatches - state.entryOrdersSent;
    return (
        <>
            <dl className='cs-breakdown' aria-label={localize('Signals and streaks')}>
                <div>
                    <dt>{localize('Entry matches')}</dt>
                    <dd>{state.entryMatches}</dd>
                </div>
                <div>
                    <dt>{localize('Orders sent')}</dt>
                    <dd>{state.entryOrdersSent}</dd>
                </div>
                <div>
                    <dt>{localize('Blocked matches')}</dt>
                    <dd>{blocked}</dd>
                </div>
                <div>
                    <dt>{localize('Longest win streak')}</dt>
                    <dd className='cs-positive'>{state.streaks.longestWins}</dd>
                </div>
                <div>
                    <dt>{localize('Longest loss streak')}</dt>
                    <dd className='cs-negative'>{state.streaks.longestLosses}</dd>
                </div>
                <div>
                    <dt>{localize('Confirmed martingale losses')}</dt>
                    <dd>{state.losses}</dd>
                </div>
            </dl>
            {blocked > 0 && (
                <details className='cs-blocked'>
                    <summary>{localize('Why matches were blocked')}</summary>
                    {Object.entries(blockedLabels).map(([reason, label]) => {
                        const count = state.blockedEntries[reason as keyof typeof blockedLabels];
                        return count ? (
                            <p key={reason}>
                                {localize(label)} <strong>{count}</strong>
                            </p>
                        ) : null;
                    })}
                </details>
            )}
        </>
    );
}
