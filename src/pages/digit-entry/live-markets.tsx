import { localize } from '@deriv-com/translations';
import type { DigitEntryState } from '@/services/digit-entry.service';

export default function LiveMarkets({ markets }: { markets: DigitEntryState['markets'] }) {
    return (
        <section className='ai-trading__results digit-entry__markets' aria-labelledby='digit-entry-market-title'>
            <h2 id='digit-entry-market-title'>{localize('Live markets')} {markets.length > 0 && `(${markets.length})`}</h2>
            {markets.length ? (
                <div className='ai-trading__market-table'>
                    <table>
                        <thead><tr><th scope='col'>{localize('Market')}</th><th scope='col'>{localize('Last digit')}</th></tr></thead>
                        <tbody>{markets.map(market => {
                            const live = !market.unavailable && market.updated && Date.now() - market.updated < 10_000;
                            const description = market.digit === undefined ? localize('Waiting for a digit')
                                : live ? undefined : localize('Live updates are unavailable.');
                            const label = description && market.digit !== undefined ? `${market.digit}. ${description}` : description;
                            return (
                                <tr key={market.symbol}>
                                    <th scope='row' title={market.name}>{market.name}</th>
                                    <td className={live ? 'digit-entry__live-digit' : 'digit-entry__live-digit digit-entry__live-digit--waiting'}
                                        title={description} aria-label={label}>{market.digit ?? '—'}</td>
                                </tr>
                            );
                        })}</tbody>
                    </table>
                </div>
            ) : <p>{localize('Live digits appear after starting the session.')}</p>}
        </section>
    );
}
