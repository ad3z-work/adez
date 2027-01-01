import { isProduction, WS_SERVERS } from '@/components/shared/utils/config/config';
import { getDecimalPlaces } from '@/components/shared/utils/currency/currency';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { getRotationOrder, releaseRotationOrder, reserveRotationOrder } from '@/external/bot-skeleton/services/tradeEngine/utils/market-rotation';
import { acquireAiRun } from './ai-run-lock';
import { compareVolatility, directContract, randomMarketIndex } from './alternating';
import { advanceScanner, appendScannerDigit, type ScannerProgress, scannerTickGap } from './consecutive-scanner';
import { type DigitEntryTrade, removeLegacyDigitHistory, type TradeTick } from './digit-entry-history';
import { digitEntryRisk, type PendingRisk } from './digit-entry-risk';
import {
    consecutiveSignalContract, DEFAULT_PARITY_STREAK, DIGIT_ENTRY_CONTRACTS, type DigitContract,
    digitEntryOrder, digitEntryStake, type DigitEntryStreaks, estimatedLossStreak, fastEntryStake, isVolatilityIndex,
    matchesDigitContract, MAX_PARITY_STREAK, readLastDigit, recordDigitEntryStreak, remainingStakeBudget,
} from './digit-entry-rules';
import { FEED_CONNECT_TIMEOUT, MarketTickStreams } from './market-tick-streams';

export type DigitEntrySettings = {
    consecutive?: boolean;
    streakEntry?: 'single' | 'recover';
    /** Undefined keeps the normal scanner. Zero rotates after every settled entry. */
    rotateAfterLosses?: number;
    skipStreak?: boolean;
    randomMarkets?: boolean;
    streakLength?: number;
    reverseStreak?: boolean;
    fastExecution?: boolean;
    bothParities?: boolean;
    bothBarriers?: boolean;
    allContracts?: boolean;
    symbols: readonly string[];
    contract: DigitContract;
    entry: number;
    stake: number;
    takeProfit: number;
    stopLoss: number;
    multiplier: number;
    after: number;
};

type LiveMarket = {
    symbol: string;
    name: string;
    ticks: number;
    digit?: number;
    digits?: readonly number[];
    progress?: ScannerProgress;
    precision?: number;
    updated?: number;
    unavailable?: boolean;
};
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
    buy?: { contract_id: number; buy_price?: number | string; payout?: number | string };
    subscription?: { id: string };
    proposal_open_contract?: {
        contract_id: number;
        is_sold: boolean | number;
        profit: number | string | null;
        payout?: number | string;
        exit_spot?: number | string;
        exit_spot_time?: number;
    };
};
type SettledOrder = { profit: number; quote?: number | string; epoch?: number };
type OpenOrder = { order: NonNullable<ReturnType<typeof reserveRotationOrder>>; key: string; precision: number; symbol: string };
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
    activeMarket?: string;
    rotationLosses?: number;
    outstandingStake?: number;
    openOrders?: number;
    liveProfit?: number;
    riskFloor?: number;
    unpricedOrders?: number;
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
    private tickStreams: MarketTickStreams;
    private pendingTickChecks = new Map<string, string[]>();
    private stakeOutcomes = new Map<string, PendingRisk & { contract: DigitContract; run?: string }>();
    // The first order key identifies a Continue streak, even after that order settles.
    private continueRuns = new Map<DigitContract, string>();
    private settledStakeLosses = 0;
    private previousDigits = new Map<string, number>();
    private lastTickEpochs = new Map<string, number>();
    private feed: WebSocket;
    private refresh: ReturnType<typeof setInterval>;
    private feedOpenedAt = 0;
    private retryFeedAt = 0;
    private feedRetryDelay = 1000;
    private resumeAt = 0;
    private accountPaused = false;
    private recoveries = new Map<OpenOrder["order"], OpenOrder>();
    private retrySettlementAt = 0;
    private recheckingSettlement = false;
    private exposure = new Map<OpenOrder["order"], number>();
    private activeMarket?: string;
    private directIndex = 0;
    private rotationIndex = 0;
    private rotationLosses = 0;
    private rotationProfit: number | undefined;
    private fastEntries: { keys: Set<string>; profit?: number }[] = [];

    private get fastRotation() {
        return this.settings.rotateAfterLosses !== undefined && this.settings.fastExecution === true;
    }

    private advanceMarket() {
        this.rotationIndex = this.settings.randomMarkets
            ? randomMarketIndex(this.settings.symbols.length, this.rotationIndex)
            : (this.rotationIndex + 1) % this.settings.symbols.length;
        // Old orders still settle against exposure and P/L, but cannot block the new market's loss counter.
        this.fastEntries = [];
        this.rotationLosses = 0;
        this.continueRuns.clear();
        this.activeMarket = undefined;
    }

    private recordFastResult(key: string, profit?: number) {
        const entry = this.fastEntries.find(item => item.keys.has(key));
        if (!entry) return;
        entry.keys.delete(key);
        if (profit !== undefined) entry.profit = (entry.profit ?? 0) + profit;
        // Settle same-tick contracts together, in submission order. Earlier turns cannot rotate a new market.
        while (this.fastEntries.length && !this.fastEntries[0].keys.size) {
            const completed = this.fastEntries.shift();
            if (completed.profit === undefined) continue;
            this.rotationLosses = Number(completed.profit.toFixed(this.precision)) < 0 ? this.rotationLosses + 1 : 0;
            if (this.rotationLosses >= this.settings.rotateAfterLosses) this.advanceMarket();
        }
    }

    private get rotationMarket() {
        return this.settings.rotateAfterLosses === undefined ? undefined : this.settings.symbols[this.rotationIndex];
    }

    private finishRotationEntry(profit?: number) {
        const threshold = this.settings.rotateAfterLosses;
        if (threshold === undefined) return;
        // Parity and range contracts from the same tick form one entry, even if replies arrive out of order.
        if (profit !== undefined) this.rotationProfit = (this.rotationProfit ?? 0) + profit;
        if (this.exposure.size || this.rotationProfit === undefined) return;
        const net = Number(this.rotationProfit.toFixed(this.precision));
        this.rotationProfit = undefined;
        this.directIndex++;
        this.rotationLosses = net < 0 ? this.rotationLosses + 1 : 0;
        if (this.rotationLosses >= threshold) this.advanceMarket();
    }
    private release?: () => void;
    private pendingOrders = 0;
    private get orderPending() { return this.pendingOrders > 0; }
    private accepting = false;
    private stopReason = '';
    private tradeRequests: number[] = [];
    private settlementStream?: {
        api: TradingApi;
        listener?: { unsubscribe: () => void };
        subscriptionId?: string;
        results: Map<number, OrderMessage>;
    };
    private settlementStreamAttemptedOn?: TradingApi;
    private account: string;
    private currency: string;
    private precision: number;
    private settings: DigitEntrySettings;
    private api: TradingApi;

    constructor(private readonly publish: (state: DigitEntryState) => void) {}

    getSnapshot = () => this.state;

    private watchStatus() {
        if (this.settings.skipStreak) return 'Continuous trading · No digit filter.';
        const signal = consecutiveSignalContract(this.settings.contract, this.settings.reverseStreak);
        const group = this.settings.allContracts ? 'Even, Odd, Over 4, or Under 5' : this.settings.bothBarriers ? 'Over 4 or Under 5' :
            this.settings.bothParities ? 'even or odd' : DIGIT_ENTRY_CONTRACTS[signal].toLowerCase();
        return this.settings.consecutive ? `Watching for ${this.settings.streakLength ?? DEFAULT_PARITY_STREAK} consecutive ${group} digits.` :
            `Watching for entry digit ${this.settings.entry}.`;
    }

    clearHistory(account: string) {
        if (!account || this.state.account !== account || !this.state.history.length) return;
        this.update({ history: [] });
    }

    start(settings: DigitEntrySettings, account: string, currency: string) {
        if (this.release) {
            if (!this.accepting) throw new Error('Previous trades are still being reconciled. Start is available after they resolve.');
            return;
        }
        if ((settings.skipStreak || settings.randomMarkets) && settings.rotateAfterLosses === undefined)
            throw new Error('Continuous entries and random rotation require Alternating.');
        if (settings.rotateAfterLosses !== undefined) {
            const unique = new Set(settings.symbols);
            if (unique.size < 2 || unique.size !== settings.symbols.length)
                throw new Error('Select at least two different markets for Alternating.');
            if (!settings.consecutive || !Number.isSafeInteger(settings.rotateAfterLosses) || settings.rotateAfterLosses < 0)
                throw new Error('Choose a valid market rotation rule.');
        }
        if (!settings.symbols.length) throw new Error('Select at least one Volatility market.');
        if (settings.streakEntry !== undefined && (!['single', 'recover'].includes(settings.streakEntry) ||
            !settings.consecutive || settings.reverseStreak || settings.rotateAfterLosses !== undefined ||
            settings.bothParities || settings.bothBarriers || settings.allContracts ||
            !['DIGITEVEN', 'DIGITODD'].includes(settings.contract))) {
            throw new Error('One entry per streak requires Even or Odd in Continue mode.');
        }
        if (!Object.prototype.hasOwnProperty.call(DIGIT_ENTRY_CONTRACTS, settings.contract) ||
            (settings.consecutive ? (settings.streakLength !== undefined && (!Number.isInteger(settings.streakLength) ||
                    settings.streakLength < 1 || settings.streakLength > MAX_PARITY_STREAK)) :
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
        const currencyScale = 10 ** precision;
        if ([settings.stake, settings.takeProfit, settings.stopLoss].some(amount =>
            amount * currencyScale > Number.MAX_SAFE_INTEGER)) {
            throw new Error('The stake and risk limits must fit the account currency precision.');
        }
        if (Number(settings.stake.toFixed(precision)) !== settings.stake) {
            throw new Error(`The stake supports up to ${precision} decimal places in ${currency}.`);
        }
        if ([settings.takeProfit, settings.stopLoss].some(n => Number(n.toFixed(precision)) !== n)) {
            throw new Error(`Profit and loss limits support up to ${precision} decimal places in ${currency}.`);
        }
        const symbols = [...settings.symbols];
        if (settings.rotateAfterLosses !== undefined) symbols.sort(compareVolatility);
        const firstIndex = settings.randomMarkets ? randomMarketIndex(symbols.length) : 0;
        const release = acquireAiRun();
        if (!release) throw new Error('Another automated trading session is running.');
        this.release = release;
        this.account = account;
        this.currency = currency;
        this.precision = precision;
        this.settings = { ...settings, fastExecution: settings.rotateAfterLosses === undefined
            ? settings.fastExecution !== false : settings.fastExecution === true, symbols };
        this.api = api_base.api as unknown as TradingApi;
        this.accepting = true;
        this.stopReason = '';
        this.settlementStreamAttemptedOn = undefined;
        this.recoveries.clear();
        this.retrySettlementAt = 0;
        this.exposure.clear();
        this.directIndex = 0;
        this.rotationIndex = firstIndex;
        this.fastEntries = [];
        this.rotationLosses = 0;
        this.rotationProfit = undefined;
        this.continueRuns.clear();
        this.activeMarket = undefined;
        this.stakeOutcomes.clear();
        this.settledStakeLosses = 0;
        this.resumeAt = 0;
        this.accountPaused = false;
        this.feedRetryDelay = 1000;
        this.retryFeedAt = 0;
        this.markets.clear();
        this.pendingTickChecks.clear();
        this.update({ ...initialDigitEntryState, account, settings: this.settings,
            history: this.state.account === account ? this.state.history : [],
            running: true, status: 'Connecting to the live tick feed…' });
        if (!this.accepting) return;
        this.connectFeed();
        this.refresh = setInterval(() => this.maintain(), 250);
    }

    private connectFeed() {
        try {
            this.feedOpenedAt = Date.now();
            this.pendingTickChecks.clear();
            this.previousDigits.clear();
            this.lastTickEpochs.clear();
            const endpoint = new URL(isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING);
            if (endpoint.protocol === 'https:') endpoint.protocol = 'wss:';
            const feed = new WebSocket(endpoint);
            this.feed = feed;
            this.tickStreams = new MarketTickStreams(feed);
            feed.onopen = () => {
                if (this.feed !== feed) return;
                this.feedOpenedAt = Date.now();
                feed.send(JSON.stringify({ active_symbols: 'brief' }));
            };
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
        this.markets.forEach(market => this.invalidateMarket(market));
        this.update({ status: 'Live feed unavailable. Reconnecting automatically…',
            markets: Array.from(this.markets.values(), market => ({ ...market })) });
    }

    private maintain() {
        if (!this.release) return;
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
            if (!this.recoveries.size && !this.orderPending) {
                this.update({ status: this.resumeAt > now
                    ? 'Account reconnected. Waiting for the current cooldown.'
                    : 'Account reconnected. Waiting for a fresh matching tick.' });
            }
        }
        if (this.accepting && !this.feed && now >= this.retryFeedAt) this.connectFeed();
        if (this.feed && now - this.feedOpenedAt > (this.tickStreams.size ? 20_000 : FEED_CONNECT_TIMEOUT) &&
            !Array.from(this.markets.values()).some(market => market.updated && now - market.updated < 20_000)) {
            this.retryFeed();
        }
        if (this.feed) {
            try {
                this.tickStreams.recover(now, symbol => this.invalidateMarket(this.markets.get(symbol)));
            } catch {
                this.retryFeed();
            }
        }
        const recovery = [...this.recoveries.values()].find(trade => trade.order.contractId);
        if (recovery && !this.recheckingSettlement && (!this.orderPending || this.fastExecutionEnabled) &&
            now >= Math.max(this.retrySettlementAt, this.resumeAt) && this.sameAccount()) {
            void this.recheckSettlement(recovery);
        }
        if (this.resumeAt && now >= this.resumeAt && !this.recoveries.size && !this.orderPending && this.sameAccount()) {
            this.resumeAt = 0;
            this.update({ status: this.watchStatus() });
        }
        this.update({ markets: Array.from(this.markets.values(), market => ({ ...market })) });
        if (!this.accepting) this.finish();
    }

    stop(reason = 'Stopped.') {
        if (!this.release) return;
        if (this.accepting) {
            this.accepting = false;
            this.stopReason = reason;
            const feed = this.feed;
            this.feed = undefined;
            feed?.close();
        }
        this.update({ running: false, stopping: this.orderPending || this.exposure.size > 0 });
        this.finish();
    }

    private finish() {
        if (this.accepting || this.orderPending || this.exposure.size) return;
        clearInterval(this.refresh);
        this.continueRuns.clear();
        this.releaseIdleMarket();
        this.closeSettlementStream();
        this.feed?.close();
        this.release?.();
        this.release = undefined;
        this.update({ running: false, stopping: false, status: this.stopReason || 'Stopped.' });
    }

    private update(change: Partial<DigitEntryState>) {
        this.state = { ...this.state, ...change };
        if (this.settings) {
            // Reservations outlive the visible history and can include unconfirmed purchases.
            let outstanding = 0;
            for (const stake of this.exposure.values()) outstanding += stake;
            this.state.outstandingStake = Number(outstanding.toFixed(this.precision));
            this.state.openOrders = this.exposure.size;
            this.state.activeMarket = this.rotationMarket ?? this.activeMarket;
            this.state.rotationLosses = this.rotationLosses;
            if (this.fastRotation) this.state.losses = this.settledStakeLosses;
            Object.assign(this.state, digitEntryRisk(this.state.profit, this.stakeOutcomes.values(), this.exposure.values(), this.precision));
            this.state.markets = change.markets ?? Array.from(this.markets.values(), market => ({ ...market }));
        }
        if (!this.accepting && this.stopReason) {
            this.state.running = false;
            this.state.stopping = this.orderPending || this.exposure.size > 0;
            this.state.status = this.stopReason + (this.state.stopping
                ? ' New orders are stopped. Tracking outstanding trades until they resolve.' : '');
        }
        this.publish(this.state);
    }

    private checkRiskLimits() {
        if (!this.accepting) return;
        const risk = digitEntryRisk(this.state.profit, this.stakeOutcomes.values(), this.exposure.values(), this.precision);
        if (this.state.profit + 1e-10 >= this.settings.takeProfit) this.stop('Take profit reached.');
        else if (this.state.profit <= -this.settings.stopLoss + 1e-10) this.stop('Stop loss reached.');
        else if (risk.liveProfit <= -this.settings.stopLoss + 1e-10) {
            this.stop('Live loss estimate reached the stop-loss limit.');
        } else if (!risk.unpricedOrders && risk.liveProfit + 1e-10 >= this.settings.takeProfit) {
            this.stop('Live profit estimate reached the take-profit target.');
        }
        return risk;
    }

    private invalidateMarket(market: LiveMarket) {
        if (!market) return;
        this.previousDigits.delete(market.symbol);
        if (this.activeMarket === market.symbol) {
            this.continueRuns.clear();
            this.releaseIdleMarket();
        }
        // Neither a signal nor a provisional result may bridge a missing tick.
        this.pendingTickChecks.delete(market.symbol);
        market.digits = [];
        market.digit = undefined;
        market.progress = undefined;
        market.updated = undefined;
        market.unavailable = true;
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
        const outcome = this.stakeOutcomes.get(key);
        if (outcome) {
            outcome.stake = stake;
            const payout = Number(buy.payout);
            if (buy.payout != null && String(buy.payout).trim() && Number.isFinite(payout) && payout >= 0) outcome.payout = payout;
        }
        if (this.exposure.has(order)) this.exposure.set(order, Math.max(requestedStake, stake));
        const history = this.state.history.map(trade => trade.key === key
            ? { ...trade, contractId: buy.contract_id, stake, status: 'open' as const }
            : trade);
        this.update({ history, largestStake: Math.max(this.state.largestStake, stake) });
        const finalResult = this.settlementStream?.results.get(buy.contract_id)?.proposal_open_contract;
        // Apply a cached official result next, without stopping on an older estimate first.
        if (!finalResult?.is_sold || finalResult.profit == null || !Number.isFinite(Number(finalResult.profit))) {
            this.checkRiskLimits();
        }
    }

    private sameAccount() {
        return Object.is(this.api, api_base.api) && this.api.connection.readyState === WebSocket.OPEN &&
            authData$.getValue()?.loginid === this.account;
    }

    private receive(raw: string) {
        if (!this.accepting) return;
        let message: MarketMessage;
        try { message = JSON.parse(raw); } catch { return; }
        if (message.msg_type === 'active_symbols') {
            const awaitingSymbols = !this.tickStreams.size;
            for (const item of message.active_symbols ?? []) {
                const symbol = item.underlying_symbol ?? item.symbol;
                const name = item.underlying_symbol_name ?? item.underlying_symbol_display_name ?? item.display_name ?? symbol;
                if (!symbol || !this.settings.symbols.includes(symbol) ||
                    !isVolatilityIndex(symbol, name)) continue;
                const existing = this.markets.get(symbol);
                this.markets.set(symbol, existing ? { ...existing, name, unavailable: false } : { symbol, name, ticks: 0 });
                this.tickStreams.subscribe(symbol);
            }
            // First quotes need their own startup allowance after market discovery.
            if (awaitingSymbols && this.tickStreams.size) this.feedOpenedAt = Date.now();
            if (!this.tickStreams.size) this.retryFeed();
            else if (!this.recoveries.size && !this.orderPending && !this.resumeAt) {
                this.update({ status: this.watchStatus() });
            }
            return;
        }
        const symbol = this.tickStreams.resolve(message);
        const market = symbol && this.markets.get(symbol);
        if (!market) return;
        if (message.error) {
            this.tickStreams.failed(symbol);
            market.unavailable = true;
            this.invalidateMarket(market);
            return;
        }
        if (message.msg_type !== 'tick') return;
        if (!message.tick) {
            this.invalidateMarket(market);
            return;
        }
        const epoch = message.tick.epoch;
        const lastEpoch = this.lastTickEpochs.get(market.symbol);
        if (Number.isFinite(epoch) && lastEpoch !== undefined && epoch <= lastEpoch) return;
        const precision = message.tick.pip_size ?? market.precision;
        const digit = readLastDigit(message.tick.quote, precision);
        if (digit === undefined || !Number.isSafeInteger(epoch) || epoch <= 0) {
            this.invalidateMarket(market);
            return;
        }
        if (Number.isFinite(epoch)) {
            if (scannerTickGap(market.symbol, lastEpoch, epoch) ||
                (market.precision !== undefined && precision !== market.precision)) this.invalidateMarket(market);
            this.lastTickEpochs.set(market.symbol, epoch);
        }
        const previousDigit = this.previousDigits.get(market.symbol);
        this.previousDigits.set(market.symbol, digit);
        market.precision = precision;
        market.digit = digit;
        market.ticks += 1;
        market.updated = Date.now();
        market.unavailable = false;
        this.tickStreams.received(market.symbol);
        this.feedRetryDelay = 1000;
        const tick = { digit, quote: Number(message.tick.quote), epoch: Number.isFinite(epoch) ? epoch : undefined };
        const previousKeys = this.pendingTickChecks.get(market.symbol) ?? [];
        this.pendingTickChecks.delete(market.symbol);
        for (const previousKey of previousKeys) {
            const estimate = this.stakeOutcomes.get(previousKey);
            if (estimate && !estimate.settled && this.fastExecutionEnabled && (this.settings.rotateAfterLosses === undefined || this.fastRotation)) {
                estimate.won = matchesDigitContract(estimate.contract, digit);
            }
        }
        // Apply the live limit before this same tick can trigger another purchase.
        this.checkRiskLimits();
        const contracts: DigitContract[] = [];
        if (this.settings.skipStreak) {
            market.digits = appendScannerDigit(market.digits ?? [], digit);
            contracts.push(directContract(this.settings, this.directIndex));
        } else if (this.settings.consecutive) {
            const next = advanceScanner(digit, previousDigit, market.progress, this.settings);
            market.digits = appendScannerDigit(market.digits ?? [], digit);
            const previousCount = market.progress?.primary ?? 0;
            market.progress = next.progress;
            if (this.settings.streakEntry) {
                const target = this.settings.streakLength ?? DEFAULT_PARITY_STREAK;
                const primary = this.settings.contract;
                const opposite = consecutiveSignalContract(primary, true);
                const primaryKey = this.continueRuns.get(primary);
                const recoveryKey = this.continueRuns.get(opposite);
                // Consume the order only on its own market's next uninterrupted tick.
                if (primaryKey && previousKeys.includes(primaryKey)) {
                    this.continueRuns.delete(primary);
                    if (this.settings.streakEntry === 'recover' && matchesDigitContract(opposite, digit)) {
                        contracts.push(opposite);
                    }
                } else if (recoveryKey && previousKeys.includes(recoveryKey)) {
                    this.continueRuns.delete(opposite);
                    market.progress = { primary: 0, secondary: 0 };
                } else if (previousCount < target) {
                    contracts.push(...next.contracts);
                }
            } else {
                contracts.push(...next.contracts);
            }
            if (!this.settings.streakEntry && this.activeMarket === market.symbol && this.continueRuns.size) {
                // A nonmatching live digit ends just its own run. Never wait for a broker callback to re-arm.
                for (const contract of this.continueRuns.keys()) {
                    if (!contracts.includes(contract)) this.continueRuns.delete(contract);
                }
            }
            // Process the result and dispatch any same-market follow-up in this tick.
            // The next market need not wait for settlement once the live sequence ends.
            if (this.activeMarket === market.symbol) this.releaseIdleMarket();
        } else if (digit === this.settings.entry) {
            contracts.push(this.settings.contract);
        }
        // Keep every scanner warm, but never replay a signal that arrived before the market's turn.
        if (this.rotationMarket && (market.symbol !== this.rotationMarket || (!this.fastRotation && this.exposure.size))) contracts.length = 0;
        const entryKeys = this.fastRotation && contracts.length ? new Set<string>() : undefined;
        for (const contract of contracts) {
            if (!this.accepting) break;
            // Count every match, but send before publishing UI updates and never replay an older signal.
            this.state = { ...this.state, entryMatches: this.state.entryMatches + 1 };
            if (!this.settings.consecutive && !matchesDigitContract(this.settings.contract, previousDigit)) this.recordBlocked('previousDigit');
            else if (this.recoveries.size && !this.fastExecutionEnabled) this.recordBlocked('unconfirmedOrder');
            else if (this.activeMarket && this.activeMarket !== market.symbol) this.recordBlocked('activeOrder');
            else if (this.orderPending && !this.fastExecutionEnabled) this.recordBlocked('activeOrder');
            else if (!this.sameAccount()) this.recordBlocked('connection');
            else if (Date.now() < this.resumeAt) this.recordBlocked('cooldown');
            else void this.enter(market, tick, precision, previousDigit, contract, entryKeys);
        }
        // enter registers each successfully dispatched order before its first await.
        if (entryKeys?.size) {
            this.directIndex++;
            if (this.settings.rotateAfterLosses === 0) this.advanceMarket();
            else this.fastEntries.push({ keys: entryKeys });
            this.update({});
        }
        for (const previousKey of previousKeys) this.recordTrade(previousKey, { nextTick: tick });
    }

    private get fastExecutionEnabled() {
        return this.settings.consecutive || this.settings.fastExecution !== false;
    }

    private releaseIdleMarket() {
        if (this.continueRuns.size) return;
        if (this.exposure.size) {
            if (!this.settings.consecutive || this.settings.rotateAfterLosses !== undefined) return;
            // Only release the scanner. Keep every reservation and its ordered stake outcome.
            if (this.hasMissingOutcome()) return;
        }
        this.activeMarket = undefined;
    }

    private hasMissingOutcome() {
        for (const outcome of this.stakeOutcomes.values()) {
            if (!outcome.settled && outcome.won === undefined) return true;
        }
        return false;
    }

    private async enter(market: LiveMarket, trigger: TradeTick, precision: number, previousDigit: number | undefined, contract: DigitContract, entryKeys?: Set<string>) {
        const risk = this.checkRiskLimits();
        if (!risk || !this.accepting || !this.sameAccount()) return;
        // A missing result cannot safely be interpreted as a win or loss for martingale sizing.
        // Continuous live ticks resolve this before the next signal, without awaiting a buy reply.
        if ((!this.settings.consecutive || this.settings.streakEntry === 'recover') && this.hasMissingOutcome()) {
            this.recordBlocked('unconfirmedOrder');
            this.update({ status: 'Waiting for a missing trade result before calculating the next stake.' });
            return;
        }
        // A known target with unpriced exposure pauses entries until the remaining results are priced.
        if (this.fastRotation && risk.liveProfit >= this.settings.takeProfit) {
            this.recordBlocked('riskLimit');
            this.update({ status: 'Checking outstanding trades against take profit.' });
            return;
        }
        const { stake: base, multiplier, after } = this.settings;
        // Contracts triggered together use the same pre-entry progression.
        // A fresh signal resets the scanner, not the loss progression.
        const requestedStake = this.settings.streakEntry === 'single'
            ? digitEntryStake(base, multiplier, 0, 1, this.precision)
            : this.fastRotation
            ? fastEntryStake(base, multiplier, after, this.precision, this.settledStakeLosses,
                  Array.from(this.stakeOutcomes).filter(([key]) => !entryKeys?.has(key)).map(([, outcome]) => outcome))
            : digitEntryStake(base, multiplier, estimatedLossStreak(this.settledStakeLosses,
                  Array.from(this.stakeOutcomes.values(), outcome => outcome.won)),
                  this.settings.streakEntry === 'recover' ? 1 : after, this.precision);
        if (requestedStake === undefined) {
            this.recordBlocked('unconfirmedOrder');
            this.update({ status: 'Waiting for the previous market’s next digit or settlement to size the stake.' });
            return;
        }
        if (!Number.isFinite(requestedStake) || requestedStake <= 0) {
            this.recordBlocked('riskLimit');
            return this.stop('The calculated stake exceeds the supported currency limits.');
        }
        const remaining = remainingStakeBudget(this.settings.stopLoss, this.state.profit, this.exposure.values(), this.precision);
        if (!Number.isFinite(remaining) || remaining <= 0) {
            this.recordBlocked('riskLimit');
            if (!this.exposure.size) this.stop('Stop loss reached. No tradable stake remains within the loss budget.');
            return;
        }
        if (requestedStake > remaining) {
            this.recordBlocked('riskLimit');
            if (!this.exposure.size) this.stop('The next stake exceeds the remaining stop-loss budget.');
            else this.update({ status: 'Waiting for reserved stakes to settle before the next full stake fits the loss budget.' });
            return;
        }
        const stake = requestedStake;
        const now = Date.now();
        this.tradeRequests = this.tradeRequests.filter(time => time > now - 60_000);
        if (this.tradeRequests.length >= 66) {
            this.recordBlocked('cooldown');
            this.resumeAt = this.tradeRequests[0] + 60_000;
            this.update({ status: 'Cooling down at the Deriv request limit. Trading will resume automatically.' });
            return;
        }
        const order = reserveRotationOrder(this.account, this.fastExecutionEnabled ? this : undefined);
        if (!order) {
            this.recordBlocked('unconfirmedOrder');
            return this.stop('A previous order is still unresolved.');
        }
        this.pendingOrders += 1;
        this.exposure.set(order, stake);
        this.activeMarket = market.symbol;
        this.tradeRequests.push(now);
        const key = `${now}-${market.symbol}-${market.ticks}-${contract}`;
        let sent = false;
        try {
            const purchase = this.api.send(digitEntryOrder(contract, market.symbol, stake, this.currency));
            sent = true;
            entryKeys?.add(key);
            void purchase.then(response => {
                if (!this.recoveries.has(order)) return;
                if (response.buy?.contract_id) {
                    this.confirmPurchase(order, key, response.buy, stake);
                    // A late confirmation can already have a cached settlement. Reconcile it immediately.
                    if (!this.recheckingSettlement && this.sameAccount()) {
                        void this.recheckSettlement(this.recoveries.get(order));
                    }
                } else if (response.error) {
                    this.resolveLateRejection(order, key);
                }
            }, failure => {
                if (this.recoveries.has(order) && this.isBuyRejection(failure)) this.resolveLateRejection(order, key);
            });
            const pending = this.pendingTickChecks.get(market.symbol) ?? [];
            pending.push(key);
            this.pendingTickChecks.set(market.symbol, pending);
            if (this.settings.consecutive && !this.settings.skipStreak && !this.settings.reverseStreak && !this.continueRuns.has(contract)) {
                this.continueRuns.set(contract, key);
            }
            this.stakeOutcomes.set(key, { contract, stake, run: this.continueRuns.get(contract) });
            const trade: DigitEntryTrade = {
                key, sentAt: now, market: market.name, symbol: market.symbol, contract,
                stake, currency: this.currency, trigger, previousDigit, status: 'pending',
            };
            this.update({ status: `Buying ${DIGIT_ENTRY_CONTRACTS[contract]} on ${market.name}…`,
                entryOrdersSent: this.state.entryOrdersSent + 1,
                largestStake: Math.max(this.state.largestStake, stake),
                history: [trade, ...this.state.history].slice(0, 100) });
            if (this.fastExecutionEnabled) {
                // A failed shared subscription must not lose the purchase reply. Fall back to per-contract status.
                try { this.openSettlementStream(); } catch { this.closeSettlementStream(); }
            }
            const response = await withinTime(purchase, 12_000);
            if (response.error) {
                this.releaseOrder(order, key);
                throw new Error('Deriv rejected the order.');
            }
            const id = response.buy?.contract_id;
            if (!id) throw new Error('The purchase outcome is unconfirmed.');
            this.confirmPurchase(order, key, response.buy, stake);
            if (!this.accepting) this.update({ status: 'Waiting for the current contract to settle…' });
            await this.settlement({ order, key, precision, symbol: market.symbol });
        } catch (failure) {
            if (!sent) this.recordBlocked('sendFailed');
            if (this.isBuyRejection(failure)) this.releaseOrder(order, key);
            const unresolved = sent && this.exposure.has(order);
            if (!sent) this.releaseOrder(order, key);
            this.recordTrade(key, { status: unresolved ? 'unconfirmed' : 'rejected' });
            if (unresolved) this.recoveries.set(order, { order, key, precision, symbol: market.symbol });
            const keepScanning = unresolved && this.fastExecutionEnabled;
            if (keepScanning) this.retrySettlementAt = Date.now() + 5_000;
            else this.resumeAt = Math.max(this.resumeAt, Date.now() + 5_000);
            this.update({ status: unresolved
                ? keepScanning
                    ? 'Scanning while an unconfirmed order remains reserved.'
                    : 'Waiting for Deriv to confirm the previous order. New entries are paused.'
                : 'Deriv rejected the order. Trading will resume after a short pause.' });
        } finally {
            this.pendingOrders -= 1;
            if (!this.accepting && !this.orderPending) this.finish();
        }
    }

    private isBuyRejection(failure: unknown) {
        const rejection = failure as { msg_type?: string; echo_req?: { buy?: string | number }; error?: unknown };
        return rejection?.msg_type === 'buy' && String(rejection.echo_req?.buy) === '1' && Boolean(rejection.error);
    }

    private resolveLateRejection(order: NonNullable<ReturnType<typeof reserveRotationOrder>>, key: string) {
        this.releaseOrder(order, key);
        this.recordTrade(key, { status: 'rejected' });
        this.resumeAt = Date.now() + 5_000;
        this.checkRiskLimits();
        if (!this.accepting) this.finish();
    }

    private settleTrade(trade: OpenOrder, settled: SettledOrder) {
        const { order, key, precision } = trade;
        if (!this.exposure.has(order)) return;
        const outcome = this.stakeOutcomes.get(key);
        if (!this.settings.streakEntry && settled.profit < 0 && outcome?.run && this.continueRuns.get(outcome.contract) === outcome.run) {
            // Deriv may settle on a different tick. A late correction must not break a newer streak.
            this.continueRuns.delete(outcome.contract);
            const market = this.markets.get(trade.symbol);
            if (market?.progress) {
                const secondary = this.settings.allContracts && (outcome.contract === 'DIGITOVER' || outcome.contract === 'DIGITUNDER');
                market.progress = { ...market.progress, [secondary ? 'secondary' : 'primary']: 0 };
            }
        }
        if (this.settings.consecutive && !this.settings.skipStreak && this.settings.reverseStreak && settled.profit > 0) {
            const market = this.markets.get(trade.symbol);
            if (market) market.progress = { primary: 0, secondary: 0 };
        }
        this.releaseOrder(order, key, settled.profit);
        if (Date.now() >= this.resumeAt) this.resumeAt = 0;
        const digit = readLastDigit(settled.quote, precision);
        const result: Partial<DigitEntryTrade> = { status: 'settled', profit: settled.profit,
            settlement: digit === undefined ? undefined : { digit, quote: Number(settled.quote), epoch: settled.epoch },
        };
        const history = this.state.history.map(record => record.key === key ? { ...record, ...result } : record);
        const profit = Number((this.state.profit + settled.profit).toFixed(this.precision));
        const losses = estimatedLossStreak(this.settledStakeLosses, Array.from(
            this.stakeOutcomes.values(), outcome => outcome.settled ? outcome.won : undefined));
        this.update({ history, profit, losses, trades: this.state.trades + 1, wins: this.state.wins + Number(settled.profit > 0),
            lostTrades: this.state.lostTrades + Number(settled.profit < 0),
            streaks: recordDigitEntryStreak(this.state.streaks, settled.profit),
            status: this.accepting ? this.watchStatus() : this.state.status });
        this.checkRiskLimits();
    }

    private releaseOrder(order: OpenOrder["order"], key: string, profit?: number) {
        const outcome = this.stakeOutcomes.get(key);
        if (outcome && profit !== undefined) {
            outcome.won = profit === 0 ? undefined : profit > 0;
            outcome.settled = true;
        } else {
            if (outcome?.run && this.continueRuns.get(outcome.contract) === outcome.run &&
                this.pendingTickChecks.get(this.activeMarket)?.includes(key)) {
                this.continueRuns.delete(outcome.contract);
            }
            this.stakeOutcomes.delete(key);
        }
        // Fold only the settled prefix so a late result retains its original position.
        for (const [tradeKey, result] of this.stakeOutcomes) {
            if (!result.settled) break;
            this.settledStakeLosses = estimatedLossStreak(this.settledStakeLosses, [result.won]);
            this.stakeOutcomes.delete(tradeKey);
        }
        releaseRotationOrder(this.account, order);
        this.recoveries.delete(order);
        this.exposure.delete(order);
        if (this.fastRotation) this.recordFastResult(key, profit);
        else this.finishRotationEntry(profit);
        this.releaseIdleMarket();
    }

    private async recheckSettlement(trade: OpenOrder) {
        this.recheckingSettlement = true;
        this.pendingOrders += 1;
        try {
            await this.settlement(trade);
        } catch {
            this.retrySettlementAt = Date.now() + 5_000;
        } finally {
            this.recheckingSettlement = false;
            this.pendingOrders -= 1;
            if (!this.accepting && !this.orderPending) this.finish();
        }
    }

    private openSettlementStream() {
        if (this.settlementStreamAttemptedOn === this.api || !this.api.onMessage) return;
        this.closeSettlementStream();
        this.settlementStreamAttemptedOn = this.api;
        const stream: NonNullable<DigitEntrySession['settlementStream']> = { api: this.api, results: new Map() };
        this.settlementStream = stream;
        const read = (data: OrderMessage) => {
            const contract = data.proposal_open_contract;
            const id = data.subscription?.id;
            if (id && id === stream.subscriptionId && contract?.is_sold) {
                stream.results.set(contract.contract_id, data);
                if (stream.results.size > 256) stream.results.delete(stream.results.keys().next().value);
            }
        };
        stream.listener = stream.api.onMessage().subscribe(({ data }) => read(data));
        this.tradeRequests.push(Date.now());
        void stream.api.send({ proposal_open_contract: 1, subscribe: 1 }).then(data => {
            const id = data.subscription?.id;
            if (stream !== this.settlementStream) {
                if (id) void stream.api.send({ forget: id }).catch(() => undefined);
                return;
            }
            if (data.error || !id) {
                this.closeSettlementStream();
                return;
            }
            stream.subscriptionId = id;
            read(data);
        }, () => {
            if (stream === this.settlementStream) this.closeSettlementStream();
        });
    }

    private closeSettlementStream() {
        const stream = this.settlementStream;
        this.settlementStream = undefined;
        stream?.listener?.unsubscribe();
        if (stream?.subscriptionId) {
            void stream.api.send({ forget: stream.subscriptionId }).catch(() => undefined);
        }
    }

    private async settlement(trade: OpenOrder, shared = true): Promise<void> {
        if (!this.sameAccount()) throw new Error('Waiting for the original account to reconnect.');
        const contractId = trade.order.contractId;
        const stream = shared && this.settlementStream?.api === this.api ? this.settlementStream : undefined;
        let subscriptionId: string | undefined;
        let listener: { unsubscribe: () => void } | undefined;
        let completed = false;
        const read = (data: OrderMessage, resolve: () => void, reject: (error: unknown) => void) => {
            if (completed) return;
            const contract = data.proposal_open_contract;
            if (contract?.contract_id !== contractId) return;
            subscriptionId = data.subscription?.id ?? subscriptionId;
            const outcome = this.stakeOutcomes.get(trade.key);
            const payout = Number(contract.payout);
            if (!contract.is_sold && outcome && contract.payout != null && String(contract.payout).trim() &&
                Number.isFinite(payout) && payout >= 0 && outcome.payout !== payout) {
                outcome.payout = payout;
                this.update({});
                this.checkRiskLimits();
            }
            if (contract.is_sold && contract.profit != null && Number.isFinite(Number(contract.profit))) {
                const epoch = Number(contract.exit_spot_time);
                completed = true;
                try {
                    this.settleTrade(trade, { profit: Number(contract.profit), quote: contract.exit_spot,
                        epoch: contract.exit_spot_time != null && Number.isFinite(epoch) ? epoch : undefined });
                    resolve();
                } catch (error) {
                    reject(error);
                }
            }
        };
        try {
            await withinTime(new Promise<void>((resolve, reject) => {
                listener = this.api.onMessage().subscribe(({ data }) => {
                    if (!stream || (stream.subscriptionId && data.subscription?.id === stream.subscriptionId)) {
                        read(data, resolve, reject);
                    }
                });
                if (stream) {
                    const cached = stream.results.get(contractId);
                    if (cached) read(cached, resolve, reject);
                    return;
                }
                this.tradeRequests.push(Date.now());
                this.api.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 }).then(data => {
                    if (data.error) reject(new Error('Deriv rejected the settlement subscription.'));
                    else read(data, resolve, reject);
                }, reject);
            }), stream ? 8_000 : 35_000);
        } catch (error) {
            if (!stream) throw error;
            completed = true;
            return this.settlement(trade, false);
        } finally {
            completed = true;
            listener?.unsubscribe();
            if (!stream && subscriptionId && this.sameAccount()) {
                void this.api.send({ forget: subscriptionId }).catch(() => undefined);
            }
        }
    }
}

const listeners = new Set<() => void>();
removeLegacyDigitHistory();
export const digitEntrySession = new DigitEntrySession(() => listeners.forEach(listener => listener()));
export const alternatingSession = new DigitEntrySession(() => listeners.forEach(listener => listener()));
export const consecutiveSession = new DigitEntrySession(() => listeners.forEach(listener => listener()));

export function subscribeToDigitEntry(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
