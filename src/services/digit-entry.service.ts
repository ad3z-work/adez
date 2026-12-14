import { isProduction, WS_SERVERS } from '@/components/shared/utils/config/config';
import { getDecimalPlaces } from '@/components/shared/utils/currency/currency';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { getRotationOrder, releaseRotationOrder, reserveRotationOrder } from '@/external/bot-skeleton/services/tradeEngine/utils/market-rotation';
import { acquireAiRun } from './ai-run-lock';
import { removeLegacyDigitHistory, type DigitEntryTrade, type TradeTick } from './digit-entry-history';
import {
    DIGIT_ENTRY_CONTRACTS, digitEntryOrder, digitEntryStake, isVolatilityIndex, matchesDigitContract, nextParityStreak, readLastDigit, recordDigitEntryStreak,
    type DigitContract, type DigitEntryStreaks,
} from './digit-entry-rules';

export type DigitEntrySettings = {
    consecutive?: boolean;
    symbols: readonly string[];
    contract: DigitContract;
    entry: number;
    stake: number;
    takeProfit: number;
    stopLoss: number;
    multiplier: number;
    after: number;
};

type LiveMarket = { symbol: string; name: string; ticks: number; digit?: number; precision?: number; updated?: number; unavailable?: boolean };
type MarketMessage = {
    msg_type: string;
    error?: unknown;
    active_symbols?: { underlying_symbol?: string; symbol?: string; underlying_symbol_name?: string; underlying_symbol_display_name?: string; display_name?: string }[];
    tick?: { symbol?: string; quote?: number | string; pip_size?: number; epoch?: number };
    req_id?: number;
    subscription?: { id: string };
    echo_req?: { ticks?: string; req_id?: number };
};
type OrderMessage = {
    error?: unknown;
    buy?: { contract_id: number; buy_price?: number | string };
    subscription?: { id: string };
    proposal_open_contract?: {
        contract_id: number;
        is_sold: boolean | number;
        profit: number | string | null;
        exit_spot?: number | string;
        exit_spot_time?: number;
    };
};
type SettledOrder = { profit: number; quote?: number | string; epoch?: number };
type OpenOrder = { order: NonNullable<ReturnType<typeof reserveRotationOrder>>; key: string; precision: number };
type TradingApi = {
    connection: { readyState: number };
    send: (request: Record<string, unknown>) => Promise<OrderMessage>;
    onMessage: () => { subscribe: (handler: (event: { data: OrderMessage }) => void) => { unsubscribe: () => void } };
};

type EntryBlockReason = 'previousDigit' | 'activeOrder' | 'unconfirmedOrder' | 'cooldown' | 'connection' | 'riskLimit' | 'sendFailed';

export type DigitEntryState = {
    status: string;
    running: boolean;
    stopping: boolean;
    profit: number;
    trades: number;
    losses: number;
    wins: number;
    lostTrades: number;
    entryMatches: number;
    entryOrdersSent: number;
    largestStake: number;
    blockedEntries: Record<EntryBlockReason, number>;
    streaks: DigitEntryStreaks;
    history: DigitEntryTrade[];
    markets: LiveMarket[];
    account?: string;
    settings?: DigitEntrySettings;
};

export const initialDigitEntryState: DigitEntryState = {
    status: 'Ready to track digits.', running: false, stopping: false, profit: 0, trades: 0, losses: 0,
    wins: 0, lostTrades: 0, entryMatches: 0, entryOrdersSent: 0, largestStake: 0,
    blockedEntries: { previousDigit: 0, activeOrder: 0, unconfirmedOrder: 0, cooldown: 0, connection: 0, riskLimit: 0, sendFailed: 0 },
    streaks: { currentWins: 0, currentLosses: 0, longestWins: 0, longestLosses: 0 },
    markets: [], history: [],
};

function withinTime<T>(request: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
        request,
        new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Deriv did not confirm the request in time.')), timeoutMs);
        }),
    ]).finally(() => clearTimeout(timer));
}

export class DigitEntrySession {
    private state = { ...initialDigitEntryState };
    private markets = new Map<string, LiveMarket>();
    private subscribedSymbols = new Set<string>();
    private symbolsByRequest = new Map<number, string>();
    private symbolsByStream = new Map<string, string>();
    private pendingTickChecks = new Map<string, string>();
    private previousDigits = new Map<string, number>();
    private parityRuns = new Map<string, number>();
    private lastParityEpochs = new Map<string, number>();
    private feed: WebSocket;
    private refresh: ReturnType<typeof setInterval>;
    private feedOpenedAt = 0;
    private retryFeedAt = 0;
    private feedRetryDelay = 1000;
    private resumeAt = 0;
    private accountPaused = false;
    private recovery?: OpenOrder;
    private release?: () => void;
    private orderPending = false;
    private accepting = false;
    private stopReason = '';
    private tradeRequests: number[] = [];
    private account: string;
    private currency: string;
    private precision: number;
    private settings: DigitEntrySettings;
    private api: TradingApi;

    constructor(private readonly publish: (state: DigitEntryState) => void) {}

    getSnapshot = () => this.state;

    private watchStatus() {
        return this.settings.consecutive ? 'Watching for three consecutive matching digits.' :
            `Watching for entry digit ${this.settings.entry}.`;
    }

    clearHistory(account: string) {
        if (!account || this.state.account !== account || !this.state.history.length) return;
        this.pendingTickChecks.clear();
        this.update({ history: [] });
    }

    start(settings: DigitEntrySettings, account: string, currency: string) {
        if (this.release) return;
        if (!settings.symbols.length) throw new Error('Select at least one Volatility market.');
        if (!Object.prototype.hasOwnProperty.call(DIGIT_ENTRY_CONTRACTS, settings.contract) ||
            (settings.consecutive ? !['DIGITEVEN', 'DIGITODD'].includes(settings.contract) :
                !Number.isInteger(settings.entry) || settings.entry < 0 || settings.entry > 9) ||
            !Number.isSafeInteger(settings.after) || settings.after < 1 ||
            !Number.isFinite(settings.multiplier) || settings.multiplier < 1 ||
            [settings.stake, settings.takeProfit, settings.stopLoss].some(value => !Number.isFinite(value) || value <= 0) ||
            settings.stake > settings.stopLoss) {
            throw new Error('Check the entry digit, stake, profit target, loss limit, and martingale settings.');
        }
        if (!account || !currency || api_base.api?.connection?.readyState !== WebSocket.OPEN ||
            authData$.getValue()?.loginid !== account) throw new Error('Connect a Deriv trading account before starting.');
        if (api_base.is_running || getRotationOrder(account)) throw new Error('Stop the other bot or resolve the previous order first.');
        const precision = getDecimalPlaces(currency);
        if (Number(settings.stake.toFixed(precision)) !== settings.stake) {
            throw new Error(`The stake supports up to ${precision} decimal places in ${currency}.`);
        }
        const release = acquireAiRun();
        if (!release) throw new Error('Another automated trading session is running.');
        this.release = release;
        this.account = account;
        this.currency = currency;
        this.precision = precision;
        this.settings = { ...settings, symbols: [...settings.symbols] };
        this.api = api_base.api as unknown as TradingApi;
        this.accepting = true;
        this.stopReason = '';
        this.recovery = undefined;
        this.resumeAt = 0;
        this.accountPaused = false;
        this.feedRetryDelay = 1000;
        this.retryFeedAt = 0;
        this.markets.clear();
        this.pendingTickChecks.clear();
        this.update({ ...initialDigitEntryState, account, settings: this.settings,
            history: this.state.account === account ? this.state.history : [],
            running: true, status: 'Connecting to the live tick feed…' });
        this.connectFeed();
        this.refresh = setInterval(() => this.maintain(), 250);
    }

    private connectFeed() {
        try {
            this.feedOpenedAt = Date.now();
            this.subscribedSymbols.clear();
            this.symbolsByRequest.clear();
            this.symbolsByStream.clear();
            this.pendingTickChecks.clear();
            this.previousDigits.clear();
            this.parityRuns.clear();
            this.lastParityEpochs.clear();
            const endpoint = new URL(isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING);
            if (endpoint.protocol === 'https:') endpoint.protocol = 'wss:';
            const feed = new WebSocket(endpoint);
            this.feed = feed;
            feed.onopen = () => feed.send(JSON.stringify({ active_symbols: 'brief' }));
            feed.onmessage = event => { if (this.feed === feed) this.receive(event.data); };
            feed.onclose = () => { if (this.feed === feed && this.accepting) this.retryFeed(); };
        } catch {
            this.retryFeed();
        }
    }

    private retryFeed() {
        if (!this.accepting) return;
        const previous = this.feed;
        this.feed = undefined;
        this.retryFeedAt = Date.now() + this.feedRetryDelay;
        this.feedRetryDelay = Math.min(this.feedRetryDelay * 2, 30_000);
        previous?.close();
        this.markets.forEach(market => { market.updated = undefined; });
        this.update({ status: 'Live feed unavailable. Reconnecting automatically…',
            markets: Array.from(this.markets.values(), market => ({ ...market })) });
    }

    private maintain() {
        if (!this.accepting) return;
        const now = Date.now();
        if (!this.sameAccount()) {
            const current = api_base.api;
            if (current?.connection.readyState === WebSocket.OPEN && authData$.getValue()?.loginid === this.account) {
                if (!this.orderPending) this.api = current as unknown as TradingApi;
            } else {
                if (!this.accountPaused) {
                    this.accountPaused = true;
                    this.update({ status: 'Waiting for the original Deriv account to reconnect…' });
                }
                return;
            }
        }
        if (this.accountPaused && this.sameAccount()) {
            this.accountPaused = false;
            if (!this.recovery && !this.orderPending) {
                this.update({ status: this.resumeAt > now
                    ? 'Account reconnected. Waiting for the current cooldown.'
                    : 'Account reconnected. Waiting for a fresh matching tick.' });
            }
        }
        if (!this.feed && now >= this.retryFeedAt) this.connectFeed();
        if (this.feed && now - this.feedOpenedAt > 20_000 &&
            !Array.from(this.markets.values()).some(market => market.updated && now - market.updated < 20_000)) {
            this.retryFeed();
        }
        if (this.recovery?.order.contractId && !this.orderPending && now >= this.resumeAt && this.sameAccount()) {
            void this.recheckSettlement();
        }
        if (this.resumeAt && now >= this.resumeAt && !this.recovery && !this.orderPending && this.sameAccount()) {
            this.resumeAt = 0;
            this.update({ status: this.watchStatus() });
        }
        this.update({ markets: Array.from(this.markets.values(), market => ({ ...market })) });
    }

    stop(reason = 'Stopped.') {
        if (!this.release) return;
        if (this.accepting) {
            this.accepting = false;
            this.stopReason = reason;
            clearInterval(this.refresh);
        }
        if (this.orderPending) {
            this.update({ stopping: true, status: 'Waiting for the current order to resolve…' });
        } else {
            this.finish();
        }
    }

    private finish() {
        this.feed?.close();
        this.release?.();
        this.release = undefined;
        this.update({ running: false, stopping: false, status: this.stopReason || 'Stopped.' });
    }

    private update(change: Partial<DigitEntryState>) {
        this.state = { ...this.state, ...change };
        this.publish(this.state);
    }

    private recordBlocked(reason: EntryBlockReason) {
        const blockedEntries = this.state.blockedEntries;
        this.state = {
            ...this.state,
            blockedEntries: { ...blockedEntries, [reason]: blockedEntries[reason] + 1 },
        };
    }

    private recordTrade(key: string, change: Partial<DigitEntryTrade>) {
        const history = this.state.history.map(trade => trade.key === key ? { ...trade, ...change } : trade);
        this.update({ history });
    }

    private confirmPurchase(order: OpenOrder['order'], key: string, buy: NonNullable<OrderMessage['buy']>, requestedStake: number) {
        order.contractId = buy.contract_id;
        const price = Number(buy.buy_price);
        const stake = Number.isFinite(price) && price > 0 ? price : requestedStake;
        const history = this.state.history.map(trade => trade.key === key
            ? { ...trade, contractId: buy.contract_id, stake, status: 'open' as const }
            : trade);
        this.update({ history, largestStake: Math.max(this.state.largestStake, stake) });
    }

    private sameAccount() {
        return Object.is(this.api, api_base.api) && this.api.connection.readyState === WebSocket.OPEN &&
            authData$.getValue()?.loginid === this.account;
    }

    private receive(raw: string) {
        if (!this.accepting && !this.orderPending) return;
        let message: MarketMessage;
        try { message = JSON.parse(raw); } catch { return; }
        if (message.msg_type === 'active_symbols') {
            for (const item of message.active_symbols ?? []) {
                const symbol = item.underlying_symbol ?? item.symbol;
                const name = item.underlying_symbol_name ?? item.underlying_symbol_display_name ?? item.display_name ?? symbol;
                if (!symbol || !this.settings.symbols.includes(symbol) ||
                    !isVolatilityIndex(symbol, name) || this.subscribedSymbols.has(symbol)) continue;
                const existing = this.markets.get(symbol);
                this.markets.set(symbol, existing ? { ...existing, name, unavailable: false } : { symbol, name, ticks: 0 });
                this.subscribedSymbols.add(symbol);
                const requestId = this.subscribedSymbols.size;
                this.symbolsByRequest.set(requestId, symbol);
                this.feed.send(JSON.stringify({ ticks: symbol, subscribe: 1, req_id: requestId }));
            }
            if (!this.subscribedSymbols.size) this.retryFeed();
            else if (!this.recovery && !this.orderPending && !this.resumeAt) {
                this.update({ status: this.watchStatus() });
            }
            return;
        }
        const streamId = message.subscription?.id;
        const requestId = message.req_id ?? message.echo_req?.req_id;
        const symbol = message.tick?.symbol ?? message.echo_req?.ticks ??
            (requestId == null ? undefined : this.symbolsByRequest.get(requestId)) ??
            (streamId ? this.symbolsByStream.get(streamId) : undefined);
        const market = symbol && this.subscribedSymbols.has(symbol) && this.markets.get(symbol);
        if (!market) return;
        if (message.error) {
            market.unavailable = true;
            this.previousDigits.delete(market.symbol);
            this.parityRuns.delete(market.symbol);
            return;
        }
        if (message.msg_type !== 'tick') return;
        if (!message.tick) {
            this.previousDigits.delete(market.symbol);
            this.parityRuns.delete(market.symbol);
            return;
        }
        if (streamId) this.symbolsByStream.set(streamId, market.symbol);
        const precision = message.tick.pip_size ?? market.precision;
        const digit = readLastDigit(message.tick.quote, precision);
        if (digit === undefined) {
            this.previousDigits.delete(market.symbol);
            this.parityRuns.delete(market.symbol);
            return;
        }
        const epoch = message.tick.epoch;
        if (this.settings.consecutive && Number.isFinite(epoch)) {
            const lastEpoch = this.lastParityEpochs.get(market.symbol);
            if (lastEpoch !== undefined && epoch <= lastEpoch) return;
            this.lastParityEpochs.set(market.symbol, epoch);
        }
        const previousDigit = this.previousDigits.get(market.symbol);
        this.previousDigits.set(market.symbol, digit);
        market.precision = precision;
        market.digit = digit;
        market.ticks += 1;
        market.updated = Date.now();
        market.unavailable = false;
        this.feedRetryDelay = 1000;
        const tick = { digit, quote: Number(message.tick.quote), epoch: Number.isFinite(epoch) ? epoch : undefined };
        const previousKey = this.pendingTickChecks.get(market.symbol);
        if (previousKey) this.pendingTickChecks.delete(market.symbol);
        let triggered = digit === this.settings.entry;
        if (this.settings.consecutive) {
            const streak = nextParityStreak(this.settings.contract, digit, this.parityRuns.get(market.symbol) ?? 0);
            this.parityRuns.set(market.symbol, streak);
            triggered = streak === 3;
        }
        if (this.accepting && triggered) {
            // Count every match, but send before publishing UI updates and never replay an older signal.
            this.state = { ...this.state, entryMatches: this.state.entryMatches + 1 };
            if (!matchesDigitContract(this.settings.contract, previousDigit)) this.recordBlocked('previousDigit');
            else if (this.recovery) this.recordBlocked('unconfirmedOrder');
            else if (this.orderPending) this.recordBlocked('activeOrder');
            else if (!this.sameAccount()) this.recordBlocked('connection');
            else if (Date.now() < this.resumeAt) this.recordBlocked('cooldown');
            else void this.enter(market, tick, precision, previousDigit);
        }
        if (previousKey) this.recordTrade(previousKey, { nextTick: tick });
    }

    private async enter(market: LiveMarket, trigger: TradeTick, precision: number, previousDigit: number) {
        const requestedStake = digitEntryStake(this.settings.stake, this.settings.multiplier, this.state.losses, this.settings.after, this.precision);
        const scale = 10 ** this.precision;
        const remaining = Math.floor((this.settings.stopLoss + this.state.profit) * scale + 1e-8) / scale;
        if (remaining <= 0) {
            this.recordBlocked('riskLimit');
            return this.stop('Stop loss reached. No tradable stake remains within the loss budget.');
        }
        const stake = Math.min(requestedStake, remaining);
        const now = Date.now();
        this.tradeRequests = this.tradeRequests.filter(time => time > now - 60_000);
        if (this.tradeRequests.length >= 66) {
            this.recordBlocked('cooldown');
            this.resumeAt = this.tradeRequests[0] + 60_000;
            this.update({ status: 'Cooling down at the Deriv request limit. Trading will resume automatically.' });
            return;
        }
        const order = reserveRotationOrder(this.account);
        if (!order) {
            this.recordBlocked('unconfirmedOrder');
            return this.stop('A previous order is still unresolved.');
        }
        this.orderPending = true;
        this.tradeRequests.push(now, now);
        const key = `${now}-${market.symbol}-${market.ticks}`;
        let sent = false;
        try {
            const purchase = this.api.send(digitEntryOrder(this.settings.contract, market.symbol, stake, this.currency));
            sent = true;
            void purchase.then(response => {
                if (this.recovery?.order !== order) return;
                if (response.buy?.contract_id) {
                    this.confirmPurchase(order, key, response.buy, stake);
                } else if (response.error) {
                    this.resolveLateRejection(order, key);
                }
            }, failure => {
                if (this.recovery?.order === order && this.isBuyRejection(failure)) this.resolveLateRejection(order, key);
            });
            this.pendingTickChecks.set(market.symbol, key);
            const trade: DigitEntryTrade = {
                key, sentAt: now, market: market.name, symbol: market.symbol, contract: this.settings.contract,
                stake, currency: this.currency, trigger, previousDigit, status: 'pending',
            };
            this.update({ status: `Buying ${DIGIT_ENTRY_CONTRACTS[this.settings.contract]} on ${market.name}…`,
                entryOrdersSent: this.state.entryOrdersSent + 1,
                history: [trade, ...this.state.history].slice(0, 100) });
            const response = await withinTime(purchase, 12_000);
            if (response.error) {
                releaseRotationOrder(this.account, order);
                throw new Error('Deriv rejected the order.');
            }
            const id = response.buy?.contract_id;
            if (!id) throw new Error('The purchase outcome is unconfirmed.');
            this.confirmPurchase(order, key, response.buy, stake);
            if (!this.accepting) this.update({ status: 'Waiting for the current contract to settle…' });
            const settled = await this.settlement(id);
            this.settleTrade({ order, key, precision }, settled);
        } catch (failure) {
            if (!sent) this.recordBlocked('sendFailed');
            if (this.isBuyRejection(failure)) releaseRotationOrder(this.account, order);
            const unresolved = getRotationOrder(this.account) === order;
            this.recordTrade(key, { status: unresolved ? 'unconfirmed' : 'rejected' });
            if (unresolved) this.recovery = { order, key, precision };
            this.resumeAt = Date.now() + 5_000;
            this.update({ status: unresolved
                ? 'Waiting for Deriv to confirm the previous order. New entries are paused.'
                : 'Deriv rejected the order. Trading will resume after a short pause.' });
            if (!this.accepting && unresolved) this.stopReason = 'Stopped with an order still unconfirmed. Check Deriv trade history.';
        } finally {
            this.orderPending = false;
            if (!this.accepting) this.finish();
        }
    }

    private isBuyRejection(failure: unknown) {
        const rejection = failure as { msg_type?: string; echo_req?: { buy?: string }; error?: unknown };
        return rejection?.msg_type === 'buy' && rejection.echo_req?.buy === '1' && Boolean(rejection.error);
    }

    private resolveLateRejection(order: NonNullable<ReturnType<typeof reserveRotationOrder>>, key: string) {
        releaseRotationOrder(this.account, order);
        this.recovery = undefined;
        this.recordTrade(key, { status: 'rejected' });
        this.resumeAt = Date.now() + 5_000;
    }

    private settleTrade(trade: OpenOrder, settled: SettledOrder) {
        const { order, key, precision } = trade;
        releaseRotationOrder(this.account, order);
        this.recovery = undefined;
        this.resumeAt = 0;
        const digit = readLastDigit(settled.quote, precision);
        this.recordTrade(key, { status: 'settled', profit: settled.profit,
            settlement: digit === undefined ? undefined : { digit, quote: Number(settled.quote), epoch: settled.epoch },
        });
        const profit = this.state.profit + settled.profit;
        const losses = settled.profit > 0 ? 0 : settled.profit < 0 ? this.state.losses + 1 : this.state.losses;
        this.update({ profit, losses, trades: this.state.trades + 1, wins: this.state.wins + Number(settled.profit > 0),
            lostTrades: this.state.lostTrades + Number(settled.profit < 0),
            streaks: recordDigitEntryStreak(this.state.streaks, settled.profit),
            status: this.accepting ? this.watchStatus() : this.state.status });
        if (profit + 1e-10 >= this.settings.takeProfit) this.stop('Take profit reached.');
        if (profit <= -this.settings.stopLoss + 1e-10) this.stop('Stop loss reached.');
    }

    private async recheckSettlement() {
        const trade = this.recovery;
        this.orderPending = true;
        try {
            const settled = await this.settlement(trade.order.contractId);
            this.settleTrade(trade, settled);
        } catch {
            this.resumeAt = Date.now() + 5_000;
        } finally {
            this.orderPending = false;
            if (!this.accepting) this.finish();
        }
    }

    private async settlement(contractId: number): Promise<SettledOrder> {
        if (!this.sameAccount()) throw new Error('Waiting for the original account to reconnect.');
        let subscriptionId: string | undefined;
        let listener: { unsubscribe: () => void } | undefined;
        function read(data: OrderMessage, resolve: (value: SettledOrder) => void) {
            const contract = data.proposal_open_contract;
            if (contract?.contract_id !== contractId) return;
            subscriptionId = data.subscription?.id ?? subscriptionId;
            if (contract.is_sold && contract.profit != null && Number.isFinite(Number(contract.profit))) {
                const epoch = Number(contract.exit_spot_time);
                resolve({ profit: Number(contract.profit), quote: contract.exit_spot,
                    epoch: contract.exit_spot_time != null && Number.isFinite(epoch) ? epoch : undefined });
            }
        }
        try {
            return await withinTime(new Promise<SettledOrder>((resolve, reject) => {
                listener = this.api.onMessage().subscribe(({ data }) => read(data, resolve));
                this.api.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 }).then(data => {
                    if (data.error) reject(new Error('Deriv rejected the settlement subscription.'));
                    else read(data, resolve);
                }, reject);
            }), 35_000);
        } finally {
            listener?.unsubscribe();
            if (subscriptionId && this.sameAccount()) {
                void this.api.send({ forget: subscriptionId }).catch(() => undefined);
            }
        }
    }
}

const listeners = new Set<() => void>();
removeLegacyDigitHistory();
export const digitEntrySession = new DigitEntrySession(() => listeners.forEach(listener => listener()));
export const consecutiveSession = new DigitEntrySession(() => listeners.forEach(listener => listener()));

export function subscribeToDigitEntry(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
