import { useRef, useState } from 'react';
import type { HedgeMarket } from '@/services/hedging-rules';
import { localize } from '@deriv-com/translations';
import { Icon } from './icons';

type Props = {
    markets: readonly HedgeMarket[];
    selected: readonly string[];
    onApply: (symbols: readonly string[]) => void;
    disabled: boolean;
};

export default function MarketPicker({ markets, selected, onApply, disabled }: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [draft, setDraft] = useState<readonly string[]>([]);
    const all = markets.map(market => market.symbol);

    function open() {
        setDraft(selected);
        dialog.current?.showModal();
    }

    return (
        <>
            <button
                type='button'
                className='cs-button cs-picker'
                onClick={open}
                aria-haspopup='dialog'
                disabled={disabled || !markets.length}
            >
                <Icon name='markets' size={16} />
                {localize('Markets')} <span>{selected.length}</span>
                <Icon name='chevron' size={15} />
            </button>
            <dialog className='cs-dialog' ref={dialog} aria-labelledby='cs-choose-title'>
                <div className='cs-dialog-title'>
                    <h2 id='cs-choose-title'>{localize('Volatility markets')}</h2>
                    <button
                        type='button'
                        className='cs-icon'
                        onClick={() => dialog.current?.close()}
                        aria-label={localize('Close')}
                    >
                        <Icon name='close' size={20} />
                    </button>
                </div>
                <div className='cs-select-actions'>
                    <button type='button' onClick={() => setDraft(all)} disabled={draft.length === all.length}>
                        {localize('Select all')}
                    </button>
                    <button type='button' onClick={() => setDraft([])} disabled={!draft.length}>
                        {localize('Clear selection')}
                    </button>
                </div>
                <div className='cs-options'>
                    {markets.map(({ symbol, name }) => {
                        const checked = draft.includes(symbol);
                        return (
                            <label key={symbol} data-checked={checked}>
                                <input
                                    type='checkbox'
                                    checked={checked}
                                    onChange={() =>
                                        setDraft(checked ? draft.filter(item => item !== symbol) : [...draft, symbol])
                                    }
                                />
                                {name}
                            </label>
                        );
                    })}
                </div>
                <div className='cs-dialog-actions'>
                    <span role='status'>
                        {draft.length
                            ? localize('{{count}} selected', { count: draft.length })
                            : localize('Select a market')}
                    </span>
                    <button
                        type='button'
                        className='cs-button cs-primary'
                        disabled={disabled || !draft.length}
                        onClick={() => {
                            onApply(all.filter(symbol => draft.includes(symbol)));
                            dialog.current?.close();
                        }}
                    >
                        {localize('Apply selection')}
                    </button>
                </div>
            </dialog>
        </>
    );
}
