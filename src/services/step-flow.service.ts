import { getDecimalPlaces } from '@/components/shared/utils/currency/currency';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { authData$, isAuthorized$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import {
    getRotationOrder,
    releaseRotationOrder,
    reserveRotationOrder,
} from '@/external/bot-skeleton/services/tradeEngine/utils/market-rotation';
import type { MarketTick } from './ai-market-analysis';
import { acquireAiRun } from './ai-run-lock';
import { trackStepTicks } from './hedging-tick-analysis';
import { analyseStepFlow, isStepQuoteAcceptable, type StepDirection, type StepSignal } from './step-flow-signal';
import { StepStakeLedger, type StepStakeState, validStepMultiplier } from './step-flow-stakes';

export type StepFlowSettings = {
    symbol: string;
    stake: number;
    multiplier?: number;
    takeProfit: number;
    stopLoss: number;
    fast: boolean;
    maxOpen: number;
};

export type StepFlowTrade = {
    id: number;
    epoch: number;
    symbol: string;
    direction: 'Rise' | 'Fall';
    stake: number;
    level: number;
    estimate?: 'Won' | 'Lost';
    payout: number;
    status: 'Sending' | 'Open' | 'Won' | 'Lost' | 'Refunded' | 'Rejected' | 'Unknown';
    contractId?: number;
    entry?: number;
    exit?: number;
    profit?: number;
    message?: string;
};

type Quote = { ask: number; payout: number; epoch: number };

export type StepFlowState = StepStakeState & {
    account?: string;
    currency?: string;
    settings?: StepFlowSettings;
    symbol: string;
    running: boolean;
    locked: boolean;
    status: string;
    profit: number;
    liveProfit: number;
    exposure: number;
    open: number;
    wins: number;
    highestStake: number;
    longestWins: number;
    longestLosses: number;
    losses: number;
    trades: StepFlowTrade[];
    ticks: MarketTick[];
    signal?: StepSignal;
    feed: 'connecting' | 'live' | 'stale';
    quotes: Partial<Record<StepDirection, Quote>>;
};

const initialState: StepFlowState = {
    symbol: '',
    running: false,
    locked: false,
    status: 'Ready',
    profit: 0,
    liveProfit: 0,
    nextStake: null,
    level: 0,
    provisional: false,
    waitingForOutcome: false,
    exposure: 0,
    open: 0,
    wins: 0,
    highestStake: 0,
    longestWins: 0,
    longestLosses: 0,
    losses: 0,
    trades: [],
    ticks: [],
    feed: 'connecting',
    quotes: {},
};

type Amount = string | number | null;
type Contract = {
    contract_id?: string | number;
    is_sold?: boolean | number;
    profit?: Amount;
    entry_spot?: Amount;
    entry_tick?: Amount;
    entry_tick_time?: Amount;
    entry_spot_time?: Amount;
    exit_spot?: Amount;
    exit_tick?: Amount;
};
type Reply = {
    time?: number;
    msg_type?: string;
    echo_req?: { buy?: string };
    error?: { message?: string; code?: string };
    proposal?: { id?: string; ask_price?: Amount; payout?: Amount; spot_time?: number };
    buy?: { contract_id?: number; start_time?: Amount };
    proposal_open_contract?: Contract;
};
type Api = {
    send(request: Record<string, unknown>): Promise<Reply>;
    onMessage(): { subscribe(handler: (event: { data: Reply }) => void): { unsubscribe(): void } };
};
type Run = StepFlowSettings & {
    account: string;
    currency: string;
    precision: number;
    release: () => void;
    sizing: StepStakeLedger;
};
type Order = NonNullable<ReturnType<typeof reserveRotationOrder>>;

const amount = (value?: Amount) =>
    value == null || !String(value).trim() || !Number.isFinite(Number(value)) ? undefined : Number(value);
const isStep = (symbol: string) => /^stpRNG[2-5]?$/.test(symbol);
const stepSize = (symbol: string) => Number(symbol.slice('stpRNG'.length) || 1) / 10;
const isPending = (trade: StepFlowTrade) => ['Sending', 'Open', 'Unknown'].includes(trade.status);
const rejectedBuy = (reply: Reply, id: string) =>
    !!reply?.error &&
    ((reply.msg_type === 'buy' && reply.echo_req?.buy === id) ||
        [
            'InsufficientBalance',
            'PriceMoved',
            'ProposalExpired',
            'InvalidContractProposal',
            'InvalidProposal',
            'ContractBuyValidationError',
            'MarketIsClosed',
        ].includes(reply.error.code));

function accountApi(account: string, currency: string) {
    const auth = authData$.getValue();
    // Both OAuth and PAT sockets must complete their own balance verification after every reconnect.
    if (
        !account ||
        !currency ||
        auth?.loginid !== account ||
        auth.currency !== currency ||
        !isAuthorized$.getValue() ||
        !api_base.isCurrentSocketAuthorized ||
        api_base.api?.connection?.readyState !== WebSocket.OPEN
    )
        return;
    return api_base.api as unknown as Api;
}

export class StepFlowSession {
    private state = initialState;
    private listeners = new Set<() => void>();
    private run?: Run;
    private sequence = 0;
    private lastEpoch = 0;
    private watchers = 0;
    private feedVersion = 0;
    private disconnect?: () => void;
    private reconnectTimer?: ReturnType<typeof setTimeout>;
    private staleTimer?: ReturnType<typeof setTimeout>;
    private unwatchAccount?: () => void;
    private clock?: { offset: number; measured: number };
    private nextClockCheck = 0;

    private nowEpoch() {
        const now = Date.now();
        const valid = this.clock && now >= this.clock.measured && now - this.clock.measured < 90_000;
        return Math.floor(now / 1000) + (valid ? this.clock.offset : 0);
    }

    private syncClock() {
        const api = api_base.api as unknown as Api;
        const sent = Date.now();
        if (sent < this.nextClockCheck || api_base.api?.connection?.readyState !== WebSocket.OPEN) return;
        this.nextClockCheck = sent + 10_000;
        // Never derive the offset from the feed itself. A delayed tick must still appear delayed.
        void Promise.resolve()
            .then(() => withDeadline(api.send({ time: 1 }), 1500))
            .then(reply => {
                const received = Date.now();
                if (
                    api_base.api !== (api as unknown) ||
                    !Number.isSafeInteger(reply?.time) ||
                    reply.time <= 0 ||
                    received < sent ||
                    received - sent > 1500
                )
                    return;
                this.clock = { measured: received, offset: reply.time - Math.floor((sent + received) / 2000) };
                this.nextClockCheck = received + 60_000;
            })
            .catch(() => undefined);
    }

    getSnapshot = () => this.state;
    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    private update(change: Partial<StepFlowState>): void {
        // Publish the stop with the triggering result, before listeners can act on the tick.
        const run = this.run;
        if (run && this.state.running && change.running !== false && change.liveProfit !== undefined) {
            const settled = change.profit ?? this.state.profit;
            if (settled >= run.takeProfit) return this.halt('Take profit reached.', change);
            if (settled <= -run.stopLoss) return this.halt('Stop loss reached.', change);
            if (change.liveProfit >= run.takeProfit)
                return this.halt('Take profit reached on estimated live results.', change);
            if (change.liveProfit <= -run.stopLoss)
                return this.halt('Stop loss reached on estimated live results.', change);
        }
        this.state = { ...this.state, ...change };
        this.listeners.forEach(listener => listener());
    }

    private sizeOrders(run: Run, trades = this.state.trades, profit = this.state.profit) {
        const sizing = run.sizing;
        const scale = 10 ** run.precision;
        let units = Math.round(profit * scale);
        const updated = trades.map(row => {
            const estimate = isPending(row) ? sizing.estimatedResult(row.id) : undefined;
            if (estimate) {
                units -= Math.round(row.stake * scale);
                if (estimate === 'Won') units += Math.round(row.payout * scale);
            }
            return row.estimate === estimate ? row : { ...row, estimate };
        });
        return { ...sizing.snapshot(), trades: updated, liveProfit: units / scale };
    }

    watch(symbol: string) {
        if (!isStep(symbol)) throw new Error('Select a standard Step Index.');
        this.watchers++;
        this.connect(this.run?.symbol ?? symbol);
        return () => {
            this.watchers--;
            if (!this.watchers && !this.state.running) this.closeFeed();
        };
    }

    private closeFeed() {
        this.feedVersion++;
        clearTimeout(this.reconnectTimer);
        clearTimeout(this.staleTimer);
        this.disconnect?.();
        this.disconnect = undefined;
    }

    private connect(symbol: string) {
        if (this.state.symbol === symbol && this.disconnect) return;
        this.closeFeed();
        if (this.state.symbol !== symbol) this.lastEpoch = 0;
        this.update({ symbol, ticks: [], signal: undefined, quotes: {}, feed: 'connecting' });
        this.syncClock();
        const version = this.feedVersion;
        let history = true;
        const failed = () => {
            if (version !== this.feedVersion) return;
            this.closeFeed();
            this.update({ feed: 'stale', signal: undefined, quotes: {} });
            this.reconnectTimer = setTimeout(() => this.connect(symbol), 2000);
        };
        try {
            this.disconnect = trackStepTicks(
                symbol,
                ticks => {
                    if (version !== this.feedVersion) return;
                    const isHistory = history;
                    history = false;
                    const latest = ticks[ticks.length - 1];
                    if (!latest || (!isHistory && latest.epoch <= this.lastEpoch)) return;
                    this.lastEpoch = Math.max(this.lastEpoch, latest.epoch);
                    const step = stepSize(symbol);
                    this.syncClock();
                    const now = this.nowEpoch();
                    const signal = analyseStepFlow(ticks, now, step);
                    const fresh = now - latest.epoch <= 2 && latest.epoch - now <= 1;
                    clearTimeout(this.staleTimer);
                    this.staleTimer = setTimeout(() => {
                        this.update({ feed: 'stale', signal: undefined, quotes: {} });
                    }, 2500);
                    // Resolve prior exits before checking this tick's signal, even at the pending-order cap.
                    const active = this.run;
                    const observe = active && this.state.open && fresh && !isHistory;
                    if (observe) active.sizing.observe(latest);
                    this.update({
                        signal,
                        ticks: ticks.slice(-60),
                        feed: fresh ? 'live' : 'stale',
                        ...(observe ? this.sizeOrders(active) : {}),
                    });
                    // The first callback is a historical snapshot, even when its last price is current.
                    if (this.state.running && fresh && !isHistory) this.onTick(signal);
                },
                failed
            );
        } catch {
            failed();
        }
    }

    start(settings: StepFlowSettings, account: string, currency: string) {
        if (this.run) throw new Error('Wait for outstanding contracts to settle before starting again.');
        if (!accountApi(account, currency)) throw new Error('Connect a Deriv trading account before starting.');
        const precision = getDecimalPlaces(currency);
        const { stake, takeProfit, stopLoss, maxOpen, fast, symbol, multiplier = 1 } = settings;
        if (!validStepMultiplier(multiplier)) {
            throw new Error('Use a Martingale multiplier of at least 1 with up to two decimal places.');
        }
        if (
            !isStep(symbol) ||
            typeof fast !== 'boolean' ||
            !Number.isInteger(maxOpen) ||
            maxOpen < 1 ||
            maxOpen > 3 ||
            [stake, takeProfit, stopLoss].some(
                value =>
                    !Number.isFinite(value) ||
                    value <= 0 ||
                    value !== Number(value.toFixed(precision)) ||
                    value * 10 ** precision > Number.MAX_SAFE_INTEGER
            ) ||
            stake > stopLoss
        ) {
            throw new Error('Check the market, amounts and order limit. The loss limit must cover one stake.');
        }
        if (api_base.is_running || getRotationOrder(account)) throw new Error('Resolve the other bot or order first.');
        const release = acquireAiRun();
        if (!release) throw new Error('Another automated trading session is running.');
        const sizing = new StepStakeLedger(stake, multiplier, precision, stepSize(symbol));
        this.run = { ...settings, account, currency, precision, release, sizing };
        const changed = () => {
            if (this.state.running) this.halt('Account changed or logged out. Start again to resume.');
        };
        const accountListener = authData$.subscribe(current => {
            if (current?.loginid !== account || current.currency !== currency) changed();
        });
        const authorized = isAuthorized$.subscribe(value => {
            if (!value) changed();
        });
        const onStorage = (event: StorageEvent) => {
            if (event.key === null || (event.key === 'active_loginid' && event.newValue !== account)) changed();
        };
        window.addEventListener('storage', onStorage);
        this.unwatchAccount = () => {
            accountListener.unsubscribe();
            authorized.unsubscribe();
            window.removeEventListener('storage', onStorage);
        };
        this.connect(symbol);
        this.update({
            running: true,
            account,
            currency,
            settings: { ...settings },
            ...sizing.snapshot(),
            status: 'Waiting for a fresh signal',
            quotes: {},
            wins: 0,
            highestStake: 0,
            ...sizing.records(),
            losses: 0,
            profit: 0,
            liveProfit: 0,
            trades: [],
        });
    }

    stop() {
        if (this.state.running) this.halt('Stopped manually.');
    }

    clear() {
        if (this.run) return;
        this.update({
            trades: [],
            wins: 0,
            highestStake: 0,
            longestWins: 0,
            longestLosses: 0,
            losses: 0,
            profit: 0,
            liveProfit: 0,
            quotes: {},
            account: undefined,
            currency: undefined,
            settings: undefined,
            nextStake: null,
            level: 0,
            provisional: false,
            waitingForOutcome: false,
            status: 'Ready',
        });
    }

    private halt(status: string, change: Partial<StepFlowState> = {}) {
        this.unwatchAccount?.();
        this.unwatchAccount = undefined;
        const locked = (change.open ?? this.state.open) > 0;
        if (!locked) {
            this.run?.release();
            this.run = undefined;
        }
        if (!this.watchers) this.closeFeed();
        this.update({ ...change, running: false, locked, status });
    }

    private canSubmit(run: Run) {
        if (!this.state.running || this.run !== run) return false;
        const { open, exposure, profit, nextStake, waitingForOutcome } = this.state;
        const login = authData$.getValue()?.loginid;
        if (api_base.is_running || (login && login !== run.account)) {
            this.halt('Trading stopped after an account or bot change.');
            return false;
        }
        if (waitingForOutcome) {
            this.update({ status: 'Waiting for the previous contract’s exit tick.' });
            return false;
        }
        if (open >= (run.fast ? run.maxOpen : 1)) {
            this.update({ status: 'Waiting for a free order slot' });
            return false;
        }
        if (nextStake == null || Number((run.stopLoss + profit - exposure - nextStake).toFixed(run.precision)) < 0) {
            if (open) this.update({ status: 'Pending stakes reserve the remaining loss budget' });
            else this.halt('The next stake would exceed the loss limit.');
            return false;
        }
        return true;
    }

    private onTick({ direction, latest, reason }: StepSignal) {
        const run = this.run;
        if (!run || !this.canSubmit(run)) return;
        const api = accountApi(run.account, run.currency);
        if (!api) {
            this.update({ status: 'Waiting for the original Deriv connection' });
            return;
        }
        if (!direction || !latest) {
            this.update({ status: reason });
            return;
        }
        void this.quote(run, api, direction, latest);
    }

    private async quote(run: Run, api: Api, direction: StepDirection, signal: MarketTick) {
        const { epoch } = signal;
        const { nextStake: stake, level } = this.state;
        if (stake == null) return;
        const version = this.feedVersion;
        const current = () =>
            this.run === run &&
            this.state.running &&
            this.feedVersion === version &&
            this.lastEpoch === epoch &&
            this.state.feed === 'live' &&
            api === accountApi(run.account, run.currency);
        const sentAt = Date.now();
        this.update({ status: 'Checking the live ' + (direction === 'CALL' ? 'Rise' : 'Fall') + ' payout' });
        let reply: Reply;
        try {
            reply = await withDeadline(
                api.send({
                    proposal: 1,
                    basis: 'stake',
                    amount: stake,
                    currency: run.currency,
                    duration: 1,
                    duration_unit: 't',
                    underlying_symbol: run.symbol,
                    contract_type: direction,
                }),
                1000
            );
        } catch (error) {
            if (current())
                this.update({
                    status: (error as Reply)?.error?.message || 'Quote unavailable. Waiting for the next signal.',
                });
            return;
        }
        if (!current()) return;
        const proposal = reply?.proposal;
        const ask = amount(proposal?.ask_price);
        const payout = amount(proposal?.payout);
        if (reply?.error || !proposal?.id || ask === undefined || payout === undefined) {
            this.update({ status: reply?.error?.message || 'Deriv did not return a valid quote.' });
            return;
        }
        if (
            Date.now() - sentAt >= 1000 ||
            this.nowEpoch() - epoch > 2 ||
            epoch - this.nowEpoch() > 1 ||
            (proposal.spot_time != null && Number(proposal.spot_time) !== epoch)
        ) {
            this.update({ status: 'Skipped a quote from a different tick.' });
            return;
        }
        this.update({ quotes: { ...this.state.quotes, [direction]: { ask, payout, epoch } } });
        if (ask !== stake || !isStepQuoteAcceptable(ask, payout, stake)) {
            this.update({ status: 'The price or payout is outside the trading limits.' });
            return;
        }
        // Settlements, a manual stop or an account change may have occurred while quoting.
        if (!current() || !this.canSubmit(run)) return;
        if (stake !== this.state.nextStake || level !== this.state.level) {
            this.update({ status: 'Stake corrected. Waiting for a fresh quote on the next signal.' });
            return;
        }
        const order = reserveRotationOrder(run.account, this);
        if (!order) return this.halt('Another order is using this trading account.');
        const trade: StepFlowTrade = {
            id: ++this.sequence,
            epoch,
            symbol: run.symbol,
            stake,
            payout,
            level,
            direction: direction === 'CALL' ? 'Rise' : 'Fall',
            status: 'Sending',
        };
        const { trades, open, exposure } = this.state;
        // Count the entire loss before waiting for the buy acknowledgement. Never evict a pending order.
        const history = trades.filter((row, index) => index < 99 || isPending(row));
        run.sizing.submitted(trade.id, trade.direction, signal);
        this.update({
            ...run.sizing.snapshot(),
            trades: [trade, ...history],
            open: open + 1,
            status: 'Submitting ' + trade.direction,
            exposure: Number((exposure + trade.stake).toFixed(run.precision)),
        });
        if (!current()) {
            this.complete(run, order, trade, { status: 'Rejected', message: 'Cancelled before submission.' });
            return;
        }
        void this.buy(api, run, order, trade, proposal.id, ask);
    }

    private patch(id: number, change: Partial<StepFlowTrade>) {
        const trades = this.state.trades.map(row => (row.id === id ? { ...row, ...change } : row));
        const accepted = change.status === 'Open' ? trades.find(row => row.id === id) : undefined;
        this.update({
            ...(this.run ? this.sizeOrders(this.run, trades) : { trades }),
            highestStake: Math.max(this.state.highestStake, accepted?.stake ?? 0),
        });
    }

    private async buy(api: Api, run: Run, order: Order, trade: StepFlowTrade, proposalId: string, price: number) {
        // A timeout cannot prove the buy failed. Retain the reservation and accept a late broker response.
        const uncertain = () => {
            this.patch(trade.id, { status: 'Unknown', message: 'Purchase unconfirmed' });
            if (this.state.running) this.halt('Purchase unconfirmed. Check Deriv transactions before trading again.');
        };
        const timeout = setTimeout(uncertain, 8000);
        let reply: Reply;
        try {
            reply = await api.send({ buy: proposalId, price });
        } catch (error) {
            reply = error as Reply;
        } finally {
            clearTimeout(timeout);
        }
        const id = Number(reply?.buy?.contract_id);
        if (!Number.isSafeInteger(id) || id <= 0) {
            if (!rejectedBuy(reply, proposalId)) return uncertain();
            const message = reply.error.message || 'Deriv rejected the purchase.';
            this.complete(run, order, trade, { status: 'Rejected', message });
            if (this.state.running) this.halt(message);
            return;
        }
        order.contractId = id;
        const startTime = amount(reply.buy.start_time);
        if (startTime != null) run.sizing.align(trade.id, startTime + 1);
        this.patch(trade.id, { contractId: id, status: 'Open', message: undefined });
        if (this.state.running) this.update({ status: 'Monitoring live signals and open contracts' });
        this.trackSettlement(api, run, order, trade, id);
    }

    private trackSettlement(api: Api, run: Run, order: Order, trade: StepFlowTrade, id: number) {
        let done = false;
        let timer: ReturnType<typeof setTimeout>;
        let listener: { unsubscribe(): void } | undefined;
        const started = Date.now();
        const receive = ({ proposal_open_contract: contract }: Reply) => {
            if (done || Number(contract?.contract_id) !== id) return;
            const entry = amount(contract.entry_tick ?? contract.entry_spot);
            const profit = amount(contract.profit);
            if (!(contract.is_sold === 1 || contract.is_sold === true) || profit === undefined) {
                const entryTime = amount(contract.entry_tick_time ?? contract.entry_spot_time);
                if (entry !== undefined || entryTime !== undefined) {
                    run.sizing.align(trade.id, entryTime, entry);
                    this.patch(trade.id, entry !== undefined ? { entry } : {});
                }
                return;
            }
            done = true;
            clearTimeout(timer);
            listener?.unsubscribe();
            this.complete(run, order, trade, {
                status: profit > 0 ? 'Won' : profit < 0 ? 'Lost' : 'Refunded',
                profit,
                entry,
                exit: amount(contract.exit_tick ?? contract.exit_spot),
            });
        };
        // Subscription is the fast path. A bounded-rate read also recovers after a socket replacement.
        const poll = async () => {
            if (done) return;
            const current = accountApi(run.account, run.currency);
            if (current) {
                try {
                    const reply = await withDeadline(
                        current.send({ proposal_open_contract: 1, contract_id: id }),
                        5000
                    );
                    if (reply) receive(reply);
                } catch {
                    // Only a matching, sold contract can release this stake.
                }
            }
            if (done) return;
            const delayed = Date.now() - started > 30_000;
            if (delayed && this.state.running)
                this.halt('A settlement is delayed. Waiting for the original Deriv account.');
            timer = setTimeout(poll, delayed ? 10_000 : 2000);
        };
        timer = setTimeout(poll, 2500);
        // APIBase already subscribes to all open contracts on this verified account.
        // Reuse that stream without ever forgetting another bot's subscription.
        if (accountApi(run.account, run.currency) === api && api.onMessage) {
            try {
                listener = api.onMessage().subscribe(({ data }) => receive(data));
                if (done) listener.unsubscribe();
            } catch {
                // The independent status poll remains active when a socket closes mid-subscription.
            }
        }
    }

    private complete(run: Run, order: Order, trade: StepFlowTrade, result: Partial<StepFlowTrade>) {
        releaseRotationOrder(run.account, order);
        const previous = this.state;
        const change = result.profit ?? 0;
        const profit = Number((previous.profit + change).toFixed(run.precision));
        const open = previous.open - 1;
        run.sizing.settle(trade.id, change);
        const trades = previous.trades.map(row => (row.id === trade.id ? { ...row, ...result } : row));
        this.update({
            ...this.sizeOrders(run, trades, profit),
            profit,
            open,
            exposure: Number((previous.exposure - trade.stake).toFixed(run.precision)),
            wins: previous.wins + Number(change > 0),
            ...run.sizing.records(),
            losses: previous.losses + Number(change < 0),
        });
        if (!this.state.running) {
            if (!open && this.run === run) this.halt(this.state.status);
        } else if (
            !open &&
            (this.state.nextStake == null ||
                Number((run.stopLoss + profit - this.state.nextStake).toFixed(run.precision)) < 0)
        ) {
            this.halt('The next stake would exceed the loss limit.');
        }
    }
}

async function withDeadline<T>(promise: Promise<T>, ms: number) {
    let timer: ReturnType<typeof setTimeout>;
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Deriv request expired.')), ms);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

export const stepFlowSession = new StepFlowSession();
