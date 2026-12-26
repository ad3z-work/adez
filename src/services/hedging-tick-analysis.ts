import { isProduction, WS_SERVERS } from '@/components/shared/utils/config/config';
import { lowerConfidence, type MarketTick } from './ai-market-analysis';

const HISTORY_SIZE = 600;

export function analyseStepTicks(ticks: readonly MarketTick[]) {
    const latest = ticks[ticks.length - 1];
    const previous = ticks[ticks.length - 2];
    const direction = latest && previous ? Math.sign(latest.quote - previous.quote) : 0;
    let samples = 0;
    let rise = 0;
    let fall = 0;
    if (direction) {
        // Keep each sample's input tick and two-tick outcome separate from adjacent samples.
        for (let index = 1; index + 2 < ticks.length; index += 4) {
            const entry = ticks[index].quote;
            if (Math.sign(entry - ticks[index - 1].quote) !== direction) continue;
            const exit = ticks[index + 2].quote;
            samples += 1;
            if (exit > entry) rise += 1;
            if (exit < entry) fall += 1;
        }
    }
    const bias = samples >= 30
        ? lowerConfidence(rise, samples) > 0.5 ? 'Rise' : lowerConfidence(fall, samples) > 0.5 ? 'Fall' : 'Neutral'
        : undefined;
    return { latest, samples, rise, fall, bias };
}

export function trackStepTicks(
    symbol: string,
    onTicks: (ticks: readonly MarketTick[]) => void,
    onError: () => void,
) {
    const endpoint = new URL(isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING);
    if (endpoint.protocol === 'https:') endpoint.protocol = 'wss:';
    const socket = new WebSocket(endpoint);
    let ticks: MarketTick[] = [];
    let closed = false;
    const stop = () => {
        closed = true;
        clearTimeout(timer);
        socket.close();
    };
    const fail = () => {
        if (closed) return;
        stop();
        onError();
    };
    let timer = setTimeout(fail, 12_000);
    socket.onopen = () => socket.send(JSON.stringify({
        ticks_history: symbol, count: HISTORY_SIZE, end: 'latest', style: 'ticks', subscribe: 1,
    }));
    socket.onerror = fail;
    socket.onclose = fail;
    socket.onmessage = ({ data }) => {
        if (closed) return;
        try {
            const message = JSON.parse(data);
            if (message.error) return fail();
            if (message.msg_type === 'history' && Array.isArray(message.history?.prices) && Array.isArray(message.history?.times)) {
                ticks = message.history.prices.map((price: unknown, index: number) => ({
                    quote: Number(price), epoch: Number(message.history.times[index]),
                })).filter(({ quote, epoch }: MarketTick) => Number.isFinite(quote) && quote > 0 && Number.isFinite(epoch))
                    .sort((a: MarketTick, b: MarketTick) => a.epoch - b.epoch)
                    .filter((tick: MarketTick, index: number, history: MarketTick[]) => !index || tick.epoch > history[index - 1].epoch)
                    .slice(-HISTORY_SIZE);
            } else if (message.msg_type === 'tick' && message.tick?.symbol === symbol) {
                const quote = Number(message.tick.quote);
                const epoch = Number(message.tick.epoch);
                if (!Number.isFinite(quote) || quote <= 0 || !Number.isFinite(epoch) || epoch <= (ticks[ticks.length - 1]?.epoch ?? 0)) return;
                ticks = [...ticks.slice(1 - HISTORY_SIZE), { quote, epoch }];
            } else {
                return;
            }
            clearTimeout(timer);
            timer = setTimeout(fail, 12_000);
            onTicks(ticks);
        } catch {
            fail();
        }
    };
    return stop;
}
