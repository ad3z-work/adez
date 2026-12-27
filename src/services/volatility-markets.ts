import { isProduction, WS_SERVERS } from '@/components/shared/utils/config/config';
import { getHedgeMarkets, type HedgeMarket, type HedgeMode } from './hedging-rules';

const marketLists = new Map<HedgeMode, { expires: number; markets: HedgeMarket[] }>();
const lifetime = 60_000;

// Only cache instrument metadata. Tick subscriptions and trading sessions remain independent.
export function primeMarketLists(records: Parameters<typeof getHedgeMarkets>[0]) {
    marketLists.clear();
    if (!Array.isArray(records)) return;
    for (const mode of ['only', 'riseFall'] as const) {
        const markets = getHedgeMarkets(records, mode);
        if (markets.length) marketLists.set(mode, { expires: Date.now() + lifetime, markets });
    }
}

export function loadHedgeMarkets(signal: AbortSignal, mode: HedgeMode = 'only'): Promise<HedgeMarket[]> {
    if (signal.aborted) return Promise.reject(new Error('Market request cancelled.'));
    const cached = marketLists.get(mode);
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached.markets.slice());
    return new Promise((resolve, reject) => {
        const endpoint = new URL(isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING);
        if (endpoint.protocol === 'https:') endpoint.protocol = 'wss:';
        const socket = new WebSocket(endpoint);
        const timer = setTimeout(() => finish(new Error('Deriv did not return the market list.')), 12_000);
        function aborted() { finish(new Error('Market request cancelled.')); }
        function finish(error?: Error, markets: HedgeMarket[] = []) {
            clearTimeout(timer);
            signal.removeEventListener('abort', aborted);
            socket.onclose = null;
            socket.close();
            if (error) reject(error);
            else resolve(markets);
        }
        socket.onopen = () => socket.send(JSON.stringify({ active_symbols: 'brief' }));
        socket.onclose = () => finish(new Error('Could not load markets from Deriv.'));
        socket.onmessage = ({ data }) => {
            try {
                const response = JSON.parse(data);
                if (response.error) finish(new Error('Deriv rejected the market list request.'));
                else if (Array.isArray(response.active_symbols)) {
                    primeMarketLists(response.active_symbols);
                    finish(undefined, marketLists.get(mode)?.markets.slice() ?? []);
                }
            } catch {
                finish(new Error('Deriv returned an invalid market list.'));
            }
        };
        if (signal.aborted) aborted();
        else signal.addEventListener('abort', aborted, { once: true });
    });
}

export function loadVolatilityMarkets(signal: AbortSignal): Promise<HedgeMarket[]> {
    return loadHedgeMarkets(signal);
}
