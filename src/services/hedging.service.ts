export { loadHedgeMarkets } from './volatility-markets';
import { getDecimalPlaces } from '@/components/shared/utils/currency/currency';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { getRotationOrder } from '@/external/bot-skeleton/services/tradeEngine/utils/market-rotation';
import { acquireAiRun } from './ai-run-lock';
import { HEDGE_CONTRACTS, hedgeAlignment, isHedgeMarketForMode, nextHedgeStake, type HedgeMarket, type HedgeMode, type HedgeOutcome } from './hedging-rules';

type Amount = string | number | null;
type Contract = {
    is_sold?: number | boolean;
    status?: string;
    profit?: Amount;
    entry_tick?: Amount;
    entry_tick_time?: number;
    exit_tick?: Amount;
    exit_tick_time?: number;
    entry_spot?: Amount;
    entry_spot_time?: number;
    exit_spot?: Amount;
    exit_spot_time?: number;
};
type Reply = {
    error?: { message?: string };
    proposal?: { id: string; ask_price: Amount };
    buy?: { contract_id: number };
    proposal_open_contract?: Contract;
};
type Api = { connection: { readyState: number }; send(request: Record<string, unknown>): Promise<Reply> };
type Settings = { symbol: string; stake: number; multiplier: number; takeProfit: number; stopLoss: number; mode?: HedgeMode };
type Leg = { id?: number; outcome?: HedgeOutcome; problem?: string; uncertain?: boolean };
type Pair = {
    mode: HedgeMode;
    id: number;
    stake: number;
    market: string;
    onlyUps: Leg;
    onlyDowns: Leg;
    alignment?: ReturnType<typeof hedgeAlignment>;
};
export type HedgeState = {
    account?: string;
    running: boolean;
    stopping: boolean;
    locked: boolean;
    status: string;
    nextStake: number;
    profit: number;
    pairs: Pair[];
};

export const initialHedgeState: HedgeState = {
    running: false, stopping: false, locked: false, status: 'Ready', nextStake: 0, profit: 0, pairs: [],
};

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const amount = (value: Amount | undefined) => value == null || value === '' || !Number.isFinite(Number(value))
    ? undefined : Number(value);

async function request<T>(send: () => Promise<T>, timeout = 10_000): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    try {
        return await Promise.race([
            send(),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Deriv did not respond in time.')), timeout);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

export class HedgingSession {
    private state = initialHedgeState;
    private accepting = false;
    private nextId = 0;
    private api?: Api;
    private account = '';
    private listeners = new Set<() => void>();

    getSnapshot = () => this.state;
    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };

    private update(change: Partial<HedgeState>) {
        this.state = { ...this.state, ...change };
        this.listeners.forEach(listener => listener());
    }

    private currentApi() {
        if (authData$.getValue()?.loginid !== this.account ||
            api_base.api?.connection?.readyState !== WebSocket.OPEN) return undefined;
        return api_base.api as unknown as Api;
    }

    start(settings: Settings, markets: HedgeMarket[], account: string, currency: string) {
        if (this.state.running || this.state.locked) return;
        const market = markets.find(item => item.symbol === settings.symbol && isHedgeMarketForMode(item, settings.mode ?? 'only'));
        const precision = getDecimalPlaces(currency);
        const { stake, multiplier, takeProfit, stopLoss } = settings;
        if (!market || [stake, takeProfit, stopLoss].some(value => !Number.isFinite(value) || value <= 0) ||
            !Number.isFinite(multiplier) || multiplier < 1 || stake !== Number(stake.toFixed(precision)) ||
            stake * 2 > stopLoss + 1e-10) {
            throw new Error('Select a market and use valid amounts. The stop loss must cover both starting stakes.');
        }
        this.account = account;
        const api = this.currentApi();
        if (!account || !currency || !api) throw new Error('Connect a Deriv trading account before starting.');
        if (api_base.is_running || getRotationOrder(account)) throw new Error('Stop the other bot or resolve its order first.');
        const release = acquireAiRun();
        if (!release) throw new Error('Another automated trading session is running.');
        this.api = api;
        this.accepting = true;
        this.update({ ...initialHedgeState, account, running: true, nextStake: stake, status: 'Requesting both quotes…' });
        void this.run(settings, market, currency, precision, release);
    }

    stop() {
        if (!this.accepting) return;
        this.accepting = false;
        this.update({ stopping: true, status: 'Stopping after the current request is resolved…' });
    }

    private async run(settings: Settings, market: HedgeMarket, currency: string, precision: number, release: () => void) {
        const mode = settings.mode ?? 'only';
        let status = 'Stopped';
        try {
            while (this.accepting) {
                const { nextStake, profit } = this.state;
                if (profit >= settings.takeProfit - 1e-10) { status = 'Take profit reached.'; break; }
                if (!Number.isFinite(nextStake) || nextStake * 2 > settings.stopLoss + profit + 1e-10) {
                    status = 'The next pair exceeds the remaining stop-loss budget.';
                    break;
                }
                const api = this.currentApi();
                if (!api || this.api !== api) throw new Error('The trading account changed or disconnected.');
                this.update({ status: 'Requesting both quotes…' });
                const quotes = await Promise.all(HEDGE_CONTRACTS[mode].map(({ contract_type, duration }) => request(() => api.send({
                    proposal: 1, basis: 'stake', amount: nextStake, currency,
                    duration, duration_unit: 't',
                    underlying_symbol: market.symbol, contract_type,
                }))));
                if (!this.accepting) break;
                if (this.currentApi() !== api) throw new Error('The trading account changed or disconnected.');
                const orders = quotes.map(reply => {
                    const price = amount(reply.proposal?.ask_price);
                    if (!reply.proposal?.id || price === undefined || price <= 0 || price > nextStake + 1e-10) {
                        throw new Error(reply.error?.message ?? 'Deriv did not quote both contracts at this stake.');
                    }
                    return { buy: reply.proposal.id, price };
                });
                if (orders[0].buy === orders[1].buy) throw new Error('Deriv did not return distinct quotes for both legs.');
                const pair: Pair = { id: ++this.nextId, mode, stake: nextStake, market: market.name, onlyUps: {}, onlyDowns: {} };
                this.update({ status: 'Submitting both legs…', pairs: [pair, ...this.state.pairs].slice(0, 100) });
                const [rise, fall] = await Promise.all(orders.map((order, index) => this.buyAndSettle(api, order,
                    leg => this.recordLeg(pair.id, index === 0 ? 'onlyUps' : 'onlyDowns', leg))));
                const pairProfit = (rise.outcome?.profit ?? 0) + (fall.outcome?.profit ?? 0);
                this.update({ profit: this.state.profit + pairProfit });
                if (!rise.outcome || !fall.outcome) {
                    const locked = Boolean(rise.uncertain || fall.uncertain);
                    this.update({ locked });
                    status = locked ? 'A contract is unconfirmed. Check Deriv trade history before trading again.'
                        : 'Deriv rejected at least one leg. Trading stopped.';
                    break;
                }
                const alignment = hedgeAlignment(rise.outcome, fall.outcome);
                const plannedStake = nextHedgeStake(settings.stake, nextStake, settings.multiplier, precision,
                    rise.outcome, fall.outcome);
                this.update({
                    pairs: this.state.pairs.map(row => row.id === pair.id ? { ...row, alignment } : row),
                    nextStake: plannedStake,
                });
                if (this.state.profit <= -settings.stopLoss + 1e-10) { status = 'Stop loss reached.'; break; }
                if (this.state.profit >= settings.takeProfit - 1e-10) { status = 'Take profit reached.'; break; }
                if (this.accepting) await pause(1000);
            }
        } catch (failure) {
            status = (failure as Reply)?.error?.message ??
                (failure instanceof Error ? failure.message : 'Deriv could not complete the request.');
        } finally {
            this.accepting = false;
            if (!this.state.locked) release();
            this.update({ running: false, stopping: false, status });
        }
    }

    private recordLeg(id: number, direction: 'onlyUps' | 'onlyDowns', leg: Leg) {
        this.update({ pairs: this.state.pairs.map(row => row.id === id ? { ...row, [direction]: leg } : row) });
    }

    private async buyAndSettle(api: Api, order: { buy: string; price: number }, publish: (leg: Leg) => void) {
        let id: number | undefined;
        let leg: Leg;
        try {
            const reply = await request(() => api.send(order));
            if (reply.error) throw reply;
            id = reply.buy?.contract_id;
            if (!id) throw new Error('Purchase confirmation unavailable.');
            publish({ id });
            leg = { id, outcome: await this.settle(id) };
        } catch (failure) {
            const rejection = id ? undefined : (failure as Reply)?.error;
            leg = { id, uncertain: !rejection, problem: rejection?.message ??
                (rejection ? 'Purchase rejected.' : 'Contract outcome unconfirmed.') };
        }
        publish(leg);
        return leg;
    }

    private async settle(id: number): Promise<HedgeOutcome> {
        const until = Date.now() + 45_000;
        while (Date.now() < until) {
            const api = this.currentApi();
            const reply = api && await request(() => api.send({
                proposal_open_contract: 1, contract_id: id,
            }), 5000).catch(() => undefined);
            const contract = reply?.proposal_open_contract;
            const profit = amount(contract?.profit);
            if (contract?.is_sold && profit !== undefined) return {
                profit, status: contract.status ?? '',
                entry: amount(contract.entry_tick ?? contract.entry_spot),
                entryTime: amount(contract.entry_tick_time ?? contract.entry_spot_time),
                exit: amount(contract.exit_tick ?? contract.exit_spot),
                exitTime: amount(contract.exit_tick_time ?? contract.exit_spot_time),
            };
            await pause(1000);
        }
        throw new Error('Settlement outcome unconfirmed.');
    }
}

export const hedgingSession = new HedgingSession();
