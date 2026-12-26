import { type FormEvent, memo } from 'react';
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
    const choice = choiceFor(strategy);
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
                    <label>
                        {localize('Contract')}
                        <select
                            value={choice}
                            name='contract'
                            onChange={event =>
                                onStrategy(
                                    strategyFor(
                                        event.target.value as Choice,
                                        strategy.streakLength,
                                        strategy.reverseStreak
                                    )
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
                    <label>
                        {localize('Consecutive digits')}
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
                    <p className='cs-rule'>
                        <Icon name='info' size={16} />
                        {rule(strategy)}
                    </p>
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
                        {localize(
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
