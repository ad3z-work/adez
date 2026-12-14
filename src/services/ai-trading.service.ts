import { isProduction, WS_SERVERS } from '@/components/shared/utils/config/config';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import {
    getRotationOrder,
    releaseRotationOrder,
    reserveRotationOrder,
} from '@/external/bot-skeleton/services/tradeEngine/utils/market-rotation';
import { AI_CONTRACTS, AI_DURATION, AI_HISTORY, analyseMarket, passesQuote, recentPriceMovement, type MarketTick } from './ai-market-analysis';
import { acquireAiRun } from './ai-run-lock';

type Settings = { stake: number; target: number; loss: number; multiplier: number };
type Market = { symbol: string; name: string; ticks: MarketTick[]; precision: number; updated: number; available: boolean };
type OrderResponse = {
    error?: unknown;
    proposal?: { id: string; ask_price: number | string; payout: number | string };
    buy?: { contract_id: number };
    proposal_open_contract?: { contract_id: number; is_sold: boolean | number; profit: number | string | null };
};
type TradingApi = {
    connection: { readyState: number };
    send: (request: Record<string, unknown>) => Promise<OrderResponse>;
};
export type AiState = {
    running: boolean;
    stopping: boolean;
    status: string;
    markets: { symbol: string; name: string; samples: number; quote?: number; state: string }[];
    profit: number;
    trades: number;
    recovery: number;
};

const INITIAL: AiState = {
    running: false, stopping: false, status: 'Ready to scan.', markets: [], profit: 0, trades: 0, recovery: 0,
};
const MAX_RECOVERY = 3;

async function withTimeout<T>(request: Promise<T>, seconds = 12): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    try {
        return await Promise.race([
            request,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Deriv did not respond in time.')), seconds * 1000);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

export class AiTradingSession {
    private state = { ...INITIAL };
    private markets = new Map<string, Market>();
    private feed?: WebSocket;
    private timer?: ReturnType<typeof setInterval>;
    private release?: () => void;
    private busy = false;
    private stopped = true;
    private nextScan = 0;
    private terminalStatus?: string;
    private settings: Settings;
    private account: string;
    private currency: string;
    private api: TradingApi;

    constructor(private readonly publish: (state: AiState) => void) {}

    start(settings: Settings, account: string, currency: string) {
        if (this.release) return;
        if (!account || !currency || api_base.api?.connection?.readyState !== WebSocket.OPEN ||
            authData$.getValue()?.loginid !== account) throw new Error('Connect a Deriv trading account before starting.');
        if (api_base.is_running || getRotationOrder(account)) {
            throw new Error('Stop the other bot or resolve its open order before starting.');
        }
        if ([settings.stake, settings.target, settings.loss].some(value => !Number.isFinite(value) || value <= 0) ||
            settings.stake > settings.loss || !Number.isFinite(settings.multiplier) ||
            settings.multiplier < 1 || settings.multiplier > 3) {
            throw new Error('Use positive amounts, a stake no larger than the stop loss, and a multiplier from 1 to 3.');
        }
        const release = acquireAiRun();
        if (!release) throw new Error('An AI trading session is already running.');
        this.release = release;
        this.settings = settings;
        this.account = account;
        this.currency = currency;
        this.api = api_base.api as unknown as TradingApi;
        this.markets.clear();
        this.nextScan = 0;
        this.terminalStatus = undefined;
        this.stopped = false;
        this.state = { ...INITIAL, markets: [], running: true, status: 'Connecting to the live market feed…' };
        this.publish(this.state);
        try {
            const connectedAt = Date.now();
            const feed = new WebSocket(isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING);
            this.feed = feed;
            feed.onopen = () => feed.send(JSON.stringify({ active_symbols: 'brief' }));
            feed.onmessage = event => this.receive(event.data);
            feed.onclose = () => { if (!this.stopped) this.stop('The Deriv market feed disconnected.'); };
            this.timer = setInterval(() => {
                if (!this.sameAccount()) this.stop('The trading account disconnected or changed.');
                if (!this.markets.size && Date.now() - connectedAt > 20_000) this.stop('Deriv did not return the market list.');
                if (!this.stopped) void this.scan();
            }, 1000);
        } catch {
            this.stop('The live market feed could not be opened.');
        }
    }

    stop(status = 'Stopped.') {
        if (!this.release || this.stopped) return;
        this.stopped = true;
        this.terminalStatus = status;
        clearInterval(this.timer);
        this.feed?.close();
        if (this.busy) this.update({ stopping: true, status: 'Stopping after the current request is resolved…' });
        else this.finish(status);
    }

    private finish(status: string) {
        this.release?.();
        this.release = undefined;
        this.update({ running: false, stopping: false, status });
    }

    private update(change: Partial<AiState>) {
        this.state = { ...this.state, ...change };
        this.publish(this.state);
    }

    private sameAccount() {
        return Object.is(this.api, api_base.api) && this.api?.connection?.readyState === WebSocket.OPEN &&
            authData$.getValue()?.loginid === this.account;
    }

    private receive(raw: string) {
        if (this.stopped) return;
        let data;
        try { data = JSON.parse(raw); } catch { return; }
        if (data.msg_type === 'active_symbols') {
            for (const item of data.active_symbols ?? []) {
                const symbol = item.underlying_symbol ?? item.symbol;
                const name = item.underlying_symbol_name ?? item.display_name ?? item.underlying_symbol_display_name ?? symbol;
                if (typeof symbol !== 'string' ||
                    (!/^Volatility\s+\d+/i.test(name) && !/^(?:R_\d+|1HZ\d+V)$/i.test(symbol))) continue;
                if (this.markets.has(symbol)) continue;
                this.markets.set(symbol, { symbol, name, ticks: [], precision: 0, updated: 0, available: true });
                this.feed.send(JSON.stringify({
                    ticks_history: symbol, style: 'ticks', end: 'latest', count: AI_HISTORY, subscribe: 1,
                }));
            }
            if (!this.markets.size) this.stop('Deriv returned no Volatility markets.');
            return;
        }
        const market = this.markets.get(data.tick?.symbol ?? data.echo_req?.ticks_history);
        if (!market) return;
        if (data.error) { market.available = false; return; }
        if (data.msg_type === 'history' && Array.isArray(data.history?.prices) && Array.isArray(data.history?.times)) {
            market.ticks = data.history.prices.map((quote, i) => ({
                quote: Number(quote), epoch: Number(data.history.times[i]),
            })).filter(tick => Number.isFinite(tick.quote) && Number.isFinite(tick.epoch)).slice(-AI_HISTORY);
        }
        if (data.msg_type === 'tick') {
            const { quote, epoch, pip_size } = data.tick;
            const price = Number(quote);
            const time = Number(epoch);
            if (quote == null || epoch == null || !Number.isFinite(price) || !Number.isFinite(time) ||
                time < (market.ticks[market.ticks.length - 1]?.epoch ?? 0)) return;
            if (pip_size != null && Number.isInteger(Number(pip_size)) && Number(pip_size) >= 0 && Number(pip_size) <= 12) {
                market.precision = Number(pip_size);
            } else {
                return;
            }
            market.ticks.push({ quote: price, epoch: time });
            if (market.ticks.length > AI_HISTORY) market.ticks.shift();
            market.updated = Date.now();
        }
    }

    private async scan() {
        const now = Date.now();
        const fresh = (market: Market) => market.available && market.updated > now - 8_000;
        this.update({
            markets: Array.from(this.markets.values(), market => ({
                symbol: market.symbol, name: market.name, samples: market.ticks.length,
                quote: market.ticks[market.ticks.length - 1]?.quote,
                state: !market.available ? 'Unavailable' : fresh(market) ? 'Live' : market.updated ? 'Stale' : 'Loading',
            })),
        });
        if (this.busy || now < this.nextScan) return;
        const ready = Array.from(this.markets.values())
            .filter(market => fresh(market) && market.ticks.length >= AI_HISTORY)
            .map(market => ({ market, movement: recentPriceMovement(market.ticks) }))
            .filter(item => Number.isFinite(item.movement))
            .sort((a, b) => a.movement - b.movement);
        if (ready.length < 2) {
            this.update({ status: 'Waiting for live history from at least two markets…' });
            return;
        }
        const quieterMarkets = ready.slice(0, Math.ceil(ready.length / 2));
        const candidates = quieterMarkets.flatMap(({ market }) =>
            analyseMarket(market.ticks, market.precision, this.state.recovery > 0).map(signal => ({ ...signal, market }))
        ).filter(signal => signal.conservativeRate > 0.5).sort((a, b) => b.conservativeRate - a.conservativeRate);
        if (!candidates.length) {
            this.update({ status: 'Waiting for a qualifying signal among the quieter live markets.' });
            return;
        }
        const stake = Number((this.settings.stake * this.settings.multiplier ** this.state.recovery).toFixed(8));
        if (stake > this.settings.loss + this.state.profit + 1e-10) {
            this.stop('Stopped before the next stake could exceed the remaining loss budget.');
            return;
        }

        this.busy = true;
        this.nextScan = now + 6_000;
        let order;
        try {
            for (const candidate of candidates.slice(0, 3)) {
                if (this.stopped || !this.sameAccount()) return;
                const { contract, market } = candidate;
                const quote = await withTimeout(this.api.send({
                    proposal: 1, basis: 'stake', amount: stake, currency: this.currency, duration: AI_DURATION,
                    duration_unit: 't', underlying_symbol: market.symbol, contract_type: contract,
                    ...(contract === 'DIGITOVER' ? { barrier: '4' } : contract === 'DIGITUNDER' ? { barrier: '5' } : {}),
                })).catch(() => undefined);
                if (this.stopped || !this.sameAccount()) return;
                const proposal = quote?.proposal;
                const ask = Number(proposal?.ask_price);
                const current = analyseMarket(market.ticks, market.precision, this.state.recovery > 0)
                    .find(signal => signal.contract === contract);
                if (!proposal?.id || ask > stake || market.updated < Date.now() - 8_000 ||
                    !current || !passesQuote(current.conservativeRate, ask, Number(proposal.payout))) continue;
                order = reserveRotationOrder(this.account);
                if (!order) throw new Error('A previous order is still unresolved.');
                this.update({ status: `Buying ${AI_CONTRACTS[contract]} on ${market.name}…` });
                const result = await withTimeout(this.api.send({ buy: proposal.id, price: ask }));
                if (result.error) {
                    releaseRotationOrder(this.account, order);
                    order = undefined;
                    throw new Error('Deriv rejected the purchase.');
                }
                const contractId = result.buy?.contract_id;
                if (!contractId) throw new Error('Deriv did not confirm the purchase.');
                order.contractId = contractId;
                this.update({ status: `Waiting for ${market.name} to settle…` });
                const profit = await this.waitForSettlement(contractId);
                releaseRotationOrder(this.account, order);
                order = undefined;
                this.record(profit);
                return;
            }
            this.update({ status: 'Live quotes did not clear the entry threshold.' });
        } catch (error) {
            this.stop(order ? 'Order outcome is unresolved. Check your Deriv trade history before restarting.' :
                error instanceof Error ? error.message : 'The Deriv order request failed.');
            if (order) this.terminalStatus = 'Order outcome is unresolved. Check your Deriv trade history before restarting.';
        } finally {
            this.busy = false;
            if (this.stopped) this.finish(this.terminalStatus ?? 'Stopped.');
        }
    }

    private async waitForSettlement(contractId: number): Promise<number> {
        for (let attempt = 0; attempt < 40; attempt += 1) {
            if (!this.sameAccount()) break;
            const response = await withTimeout(this.api.send({ proposal_open_contract: 1, contract_id: contractId }));
            const contract = response.proposal_open_contract;
            if (contract?.contract_id === contractId && contract.is_sold) {
                const profit = Number(contract.profit);
                if (contract.profit != null && Number.isFinite(profit)) return profit;
                break;
            }
            await new Promise(resolve => setTimeout(resolve, 1500));
        }
        throw new Error('Could not verify settlement.');
    }

    private record(result: number) {
        const profit = this.state.profit + result;
        const recovery = result > 0 ? 0 : result < 0 ? this.state.recovery + 1 : this.state.recovery;
        this.update({ profit, recovery, trades: this.state.trades + 1 });
        if (profit >= this.settings.target) this.stop('Take profit reached.');
        else if (profit <= -this.settings.loss) this.stop('Stop loss reached.');
        else if (recovery > MAX_RECOVERY) this.stop('Maximum recovery attempts reached.');
        else if (!this.stopped) this.update({ status: recovery ? 'Scanning for a recovery entry.' : 'Scanning for the next entry.' });
    }
}

export const initialAiState = INITIAL;
