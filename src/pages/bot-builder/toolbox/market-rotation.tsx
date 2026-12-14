import { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { localize } from '@deriv-com/translations';
import Button from '@/components/shared_ui/button';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { OPEN_MARKET_ROTATION, readMarketRotation, saveMarketRotation } from '@/external/bot-skeleton/services/tradeEngine/utils/market-rotation';
import { useStore } from '@/hooks/useStore';
import './market-rotation.scss';

const MarketRotation = observer(() => {
    const { run_panel } = useStore();
    const dialog = useRef<HTMLDialogElement>(null);
    const [selected, setSelected] = useState<string[]>([]);
    const [available, setAvailable] = useState<{ symbol: string; name: string }[]>([]);
    const [query, setQuery] = useState('');
    const [error, setError] = useState('');
    const running = run_panel.is_running || run_panel.has_open_contract;
    const names = new Map(available.map(({ symbol, name }) => [symbol, name]));
    const search = query.trim().toLowerCase();
    const visibleMarkets = available.filter(({ symbol, name }) => `${name} ${symbol}`.toLowerCase().includes(search));

    useEffect(() => {
        function open() {
            if (dialog.current?.open) return;
            const saved = readMarketRotation();
            const markets = new Map<string, string>();
            for (const market of api_base.active_symbols) {
                const symbol = market.underlying_symbol || market.symbol;
                if (typeof symbol !== 'string') continue;
                markets.set(symbol, market.display_name || market.underlying_symbol_name || symbol);
            }
            setAvailable(Array.from(markets, ([symbol, name]) => ({ symbol, name })).sort((a, b) => a.name.localeCompare(b.name)));
            setSelected(saved);
            setQuery('');
            setError('');
            dialog.current?.showModal();
        }
        window.addEventListener(OPEN_MARKET_ROTATION, open);
        return () => window.removeEventListener(OPEN_MARKET_ROTATION, open);
    }, []);

    function save() {
        if (running) return;
        if (selected.length < 2 || selected.some(symbol => !names.has(symbol))) {
            setError(localize('Select at least two available markets.'));
            return;
        }
        try {
            saveMarketRotation(selected);
            dialog.current?.close();
        } catch {
            setError(localize('Could not save market rotation in this browser.'));
        }
    }

    return (
            <dialog ref={dialog} className='market-rotation__dialog' aria-labelledby='market-rotation-title'>
                <form onSubmit={event => { event.preventDefault(); save(); }}>
                    <h2 id='market-rotation-title'>{localize('Market rotation')}</h2>
                    {running && <p role='status'>{localize('Stop the bot before saving changes to market rotation.')}</p>}
                            <p>{localize('Select markets in the order you want to trade them. Rotation starts with the first market and follows your Trade again rules.')}</p>
                            <label htmlFor='market-rotation-search'>{localize('Find a market')}</label>
                            <input id='market-rotation-search' type='search' value={query} onChange={event => setQuery(event.target.value)} />
                            <div className='market-rotation__markets' role='group' aria-label={localize('Available markets')}>
                                {visibleMarkets.map(({ symbol, name }) => (
                                    <label key={symbol} className='market-rotation__option'>
                                        <input type='checkbox' checked={selected.includes(symbol)} onChange={event => {
                                            setError('');
                                            setSelected(previous => event.target.checked ? [...previous, symbol] : previous.filter(item => item !== symbol));
                                        }} />
                                        {name} ({symbol})
                                    </label>
                                ))}
                            </div>
                            {!available.length && <p role='status'>{localize('The market list is unavailable. Close this dialog and try again after connecting to Deriv.')}</p>}
                            {available.length > 0 && !visibleMarkets.length && <p role='status'>{localize('No markets match your search.')}</p>}
                            {selected.length > 0 && (
                                <ol aria-label={localize('Rotation order')}>
                                    {selected.map(symbol => (
                                        <li key={symbol}>
                                            {names.get(symbol) || symbol}
                                            <button type='button' aria-label={localize('Remove {{symbol}}', { symbol })} onClick={() => setSelected(previous => previous.filter(item => item !== symbol))}>
                                                {localize('Remove')}
                                            </button>
                                        </li>
                                    ))}
                                </ol>
                            )}
                    {error && <p role='alert'>{error}</p>}
                    <div className='market-rotation__actions'>
                        <Button type='button' secondary onClick={() => dialog.current?.close()}>{localize('Cancel')}</Button>
                        <Button type='submit' primary disabled={running}>{localize('Save')}</Button>
                    </div>
                </form>
            </dialog>
    );
});

export default MarketRotation;
