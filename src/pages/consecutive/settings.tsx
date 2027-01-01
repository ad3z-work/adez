import { type FormEvent, memo, useState } from 'react';
import type { ScannerSettings } from '@/services/consecutive-scanner';
import type { DigitEntrySettings } from '@/services/digit-entry.service';
import { consecutiveSignalContract, DIGIT_ENTRY_CONTRACTS, MAX_PARITY_STREAK } from '@/services/digit-entry-rules';
import { localize } from '@deriv-com/translations';
import { Icon } from './icons';
import { type Choice, choiceFor, choices, strategyFor } from './strategy';

const riskFields = [
    ['stake', 'Base stake', 1],
    ['takeProfit', 'Take profit', 5],
    ['stopLoss', 'Stop loss', 5],
    ['multiplier', 'Martingale', 2.1],
    ['after', 'After losses', 1],
] as const;

function rule(settings: ScannerSettings) {
    const { allContracts, bothParities, bothBarriers, reverseStreak, streakLength, contract } = settings;
    if (allContracts)
        return reverseStreak
            ? localize(
                  'Trade against qualifying parity and range streaks. Two orders can share one martingale progression.'
              )
            : localize(
                  'Repeat each qualifying contract on every matching tick. Both orders share one martingale progression.'
              );
    if (bothParities || bothBarriers)
        return reverseStreak
            ? localize('Trade the opposite contract after either streak reaches {{count}}.', { count: streakLength })
            : localize('After {{count}} matches, repeat on every matching tick. A loss ends that streak.', {
                  count: streakLength,
              });
    if (!reverseStreak)
        return localize(
            'After {{count}} × {{contract}}, trade {{contract}} on each next tick while the streak holds. A loss starts a new wait.',
            {
                count: streakLength,
                contract: localize(DIGIT_ENTRY_CONTRACTS[contract]),
            }
        );
    return localize('After {{count}} × {{signal}}, target {{contract}} on the next tick.', {
        count: streakLength,
        signal: localize(DIGIT_ENTRY_CONTRACTS[consecutiveSignalContract(contract, reverseStreak)]),
        contract: localize(DIGIT_ENTRY_CONTRACTS[contract]),
    });
}

type Props = {
    alternating?: boolean;
    strategy: ScannerSettings;
    onStrategy: (strategy: ScannerSettings) => void;
    settings?: DigitEntrySettings;
    currency?: string;
    running: boolean;
    open: boolean;
    onClose: () => void;
    onSubmit: (event: FormEvent<HTMLFormElement>) => void;
    onInvalid: () => void;
};

export default memo(function Settings({
    alternating,
    strategy,
    onStrategy,
    settings,
    currency,
    running,
    open,
    onClose,
    onSubmit,
    onInvalid,
}: Props) {
    const threshold = settings?.rotateAfterLosses ?? 0;
    const [rotation, setRotation] = useState(threshold > 1 ? 'custom' : String(threshold));
    const [fast, setFast] = useState(settings?.fastExecution === true);
    const choice = choiceFor(strategy);
    const [entryMode, setEntryMode] = useState<string>(settings?.streakEntry ?? 'single');
    const parity = !alternating && !strategy.reverseStreak && (choice === 'DIGITEVEN' || choice === 'DIGITODD');
    const single = parity && entryMode !== 'repeat';
    return (
        <form
            id='cs-settings'
            className='cs-panel cs-settings'
            data-open={open}
            onSubmit={onSubmit}
            onInvalid={onInvalid}
            aria-labelledby='cs-settings-title'
        >
            <header className='cs-panel-title'>
                <h2 id='cs-settings-title'>
                    <Icon name='settings' />
                    {localize('Trade settings')}
                </h2>
                <button
                    type='button'
                    className='cs-icon cs-mobile'
                    aria-label={localize('Close settings')}
                    onClick={onClose}
                >
                    <Icon name='close' />
                </button>
            </header>
            <fieldset disabled={running} className='cs-form-body'>
                <div className='cs-strategy'>
                    {alternating && (
                        <>
                            <label>
                                {localize('Fast execution')}
                                <select name='execution' value={fast ? 'fast' : 'standard'}
                                    onChange={e => setFast(e.target.value === 'fast')}>
                                    <option value='standard'>{localize('Off')}</option>
                                    <option value='fast'>{localize('On')}</option>
                                </select>
                            </label>
                            {fast && (
                                <p className='cs-help'>
                                    {localize('Orders can overlap. Pending stakes count toward stop loss. Live digits can differ from settlement, so the next stake may change.')}
                                </p>
                            )}
                            <label>
                                {localize('Market order')}
                                <select name='marketOrder' aria-label={localize('Market order')} value={strategy.randomMarkets ? 'random' : 'ascending'}
                                    onChange={e => onStrategy({ ...strategy, randomMarkets: e.target.value === 'random' })}>
                                    <option value='ascending'>{localize('Ascending volatility')}</option>
                                    <option value='random'>{localize('Random')}</option>
                                </select>
                            </label>
                            <label>
                                {localize('Switch market')}
                                <select name='rotation' value={rotation} onChange={e => setRotation(e.target.value)}>
                                    <option value='0'>{localize('After every trade')}</option>
                                    <option value='1'>{localize('After a loss')}</option>
                                    <option value='custom'>{localize('After consecutive losses')}</option>
                                </select>
                            </label>
                            {rotation === 'custom' && (
                                <label>
                                    {localize('Losses before switching')}
                                    <input name='rotationCount' type='number' inputMode='numeric' min='2' step='1'
                                        defaultValue={Math.max(2, threshold)} required />
                                </label>
                            )}
                            <p className='cs-help'>
                                {fast && rotation === '0'
                                    ? localize('Switch after sending each entry, even if Deriv later rejects it.')
                                    : localize('Rotation uses settled results. Contracts opened on the same tick count as one trade using their combined profit.')}
                            </p>
                        </>
                    )}
                    <label>
                        {localize('Contract')}
                        <select
                            value={choice}
                            name='contract'
                            onChange={event =>
                                onStrategy(
                                    { ...strategy, ...strategyFor(
                                        event.target.value as Choice,
                                        strategy.streakLength,
                                        strategy.reverseStreak
                                    ) }
                                )
                            }
                        >
                            {Object.entries(choices).map(([value, label]) => (
                                <option key={value} value={value}>
                                    {localize(label)}
                                </option>
                            ))}
                        </select>
                    </label>
                    {alternating && (
                        <label>
                            {localize('Consecutive digits')}
                            <select name='streakFilter' aria-label={localize('Consecutive digits')} value={strategy.skipStreak ? 'off' : 'on'}
                                onChange={e => onStrategy({ ...strategy, skipStreak: e.target.value === 'off' })}>
                                <option value='on'>{localize('On')}</option>
                                <option value='off'>{localize('Off')}</option>
                            </select>
                        </label>
                    )}
                    {strategy.skipStreak ? (
                        <p className='cs-rule'>
                            <Icon name='info' size={16} />
                            {fast ? localize('Buy on each eligible tick without waiting for settlement. Multiple contract types cycle in order.')
                                : localize('Buy on each fresh tick after settlement, regardless of digit. Multiple contract types cycle one at a time in the listed order.')}
                        </p>
                    ) : <>
                    <label>
                        {alternating ? localize('Streak length') : localize('Consecutive digits')}
                        <select
                            name='streakLength'
                            value={strategy.streakLength}
                            onChange={event => onStrategy({ ...strategy, streakLength: Number(event.target.value) })}
                        >
                            {Array.from({ length: MAX_PARITY_STREAK }, (_, i) => (
                                <option key={i} value={i + 1}>
                                    {i + 1}
                                </option>
                            ))}
                        </select>
                    </label>
                    <fieldset className='cs-direction'>
                        <legend>{localize('Streak direction')}</legend>
                        <div>
                            {[false, true].map(reverse => (
                                <label key={String(reverse)}>
                                    <input
                                        type='radio'
                                        name='streakDirection'
                                        value={reverse ? 'reverse' : 'continue'}
                                        checked={strategy.reverseStreak === reverse}
                                        onChange={() => onStrategy({ ...strategy, reverseStreak: reverse })}
                                    />
                                    <span>{reverse ? localize('Reverse') : localize('Continue')}</span>
                                </label>
                            ))}
                        </div>
                    </fieldset>
                    {parity && (
                        <label>
                            {localize('Streak entry')}
                            <select name='streakEntry' value={entryMode} onChange={event => setEntryMode(event.target.value)}>
                                <option value='single'>{localize('Once · Recovery off')}</option>
                                <option value='recover'>{localize('Once · Recovery on')}</option>
                                <option value='repeat'>{localize('Repeat on wins')}</option>
                            </select>
                        </label>
                    )}
                    <p className='cs-rule'>
                        <Icon name='info' size={16} />
                        {single ? localize('After {{count}} consecutive {{side}} digits, trade {{side}} once. Wait for a new streak after a win.', {
                            count: strategy.streakLength, side: localize(DIGIT_ENTRY_CONTRACTS[strategy.contract]),
                        }) : rule(strategy)}
                    </p>
                    </>}
                </div>
                <div className='cs-risk'>
                    <h3>
                        <Icon name='shield' />
                        {localize('Risk limits')}
                        {currency && <small>{currency}</small>}
                    </h3>
                    <div className='cs-risk-fields'>
                        {riskFields.map(([name, label, defaultValue]) => {
                            const count = name === 'after';
                            const factor = name === 'multiplier';
                            if (single && (count || (factor && entryMode === 'single'))) return null;
                            return (
                                <label key={name}>
                                    {localize(label)}
                                    <input
                                        type='number'
                                        name={name}
                                        inputMode={count ? 'numeric' : 'decimal'}
                                        min={count || factor ? '1' : '0.00000001'}
                                        step={count ? '1' : 'any'}
                                        defaultValue={settings?.[name] ?? defaultValue}
                                        required
                                    />
                                </label>
                            );
                        })}
                    </div>
                    <p className='cs-help'>
                        {single ? entryMode === 'recover'
                            ? localize('After a loss, try the opposite side once on the next tick. Each loss increases the next stake, even across fresh streaks. Only a win resets it to the base stake.')
                            : localize('Every signal uses the base stake. No recovery trade is placed.')
                        : localize(
                            'A multiplier of 1 keeps stakes fixed. Higher values increase the stake after losses.'
                        )}
                    </p>
                </div>
            </fieldset>
            <button type='button' onClick={onClose} className='cs-button cs-mobile cs-done'>
                {localize('Back to scanner')}
            </button>
        </form>
    );
});
