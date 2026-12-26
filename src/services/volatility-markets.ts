import { isProduction, WS_SERVERS } from '@/components/shared/utils/config/config';
import { getHedgeMarkets, type HedgeMarket, type HedgeMode } from './hedging-rules';

export function loadHedgeMarkets(signal: AbortSignal, mode: HedgeMode = 'only'): Promise<HedgeMarket[]> {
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
                else if (Array.isArray(response.active_symbols)) finish(undefined, getHedgeMarkets(response.active_symbols, mode));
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
