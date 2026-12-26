import { useCallback, useEffect, useState } from 'react';
import { isVolatilityIndex } from '@/services/digit-entry-rules';
import { loadVolatilityMarkets } from '@/services/volatility-markets';
import { localize } from '@deriv-com/translations';

export function useVolatilityMarkets() {
    const [markets, setMarkets] = useState<Awaited<ReturnType<typeof loadVolatilityMarkets>>>([]);
    const [marketError, setMarketError] = useState('');
    const [marketRequest, setMarketRequest] = useState(0);

    const retryMarkets = useCallback(() => {
        setMarketError('');
        setMarketRequest(value => value + 1);
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void loadVolatilityMarkets(controller.signal).then(
            result => {
                if (controller.signal.aborted) return;
                const eligible = result.filter(({ symbol, name }) => isVolatilityIndex(symbol, name));
                setMarkets(eligible);
                if (!eligible.length) setMarketError(localize('Deriv returned no Volatility markets.'));
            },
            () => {
                if (!controller.signal.aborted) setMarketError(localize('Could not load Volatility markets.'));
            }
        );
        return () => controller.abort();
    }, [marketRequest]);

    return { markets, marketError, retryMarkets };
}
