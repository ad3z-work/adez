import { applyMiddleware, createStore } from 'redux';
import { thunk } from 'redux-thunk';
import { getLocalizedErrorMessage } from '@/constants/backend-error-messages';
import { localize } from '@deriv-com/translations';
import { createError } from '../../../utils/error';
import { observer as globalObserver } from '../../../utils/observer';
import { api_base } from '../../api/api-base';
import { checkBlocksForProposalRequest, doUntilDone } from '../utils/helpers';
import { expectInitArg } from '../utils/sanitize';
import { getRotationOrder, nextRotationIndex, releaseRotationOrder } from '../utils/market-rotation';
import { proposalsReady, start } from './state/actions';
import * as constants from './state/constants';
import rootReducer from './state/reducers';
import Balance from './Balance';
import OpenContract from './OpenContract';
import Proposal from './Proposal';
import Purchase from './Purchase';
import Sell from './Sell';
import Ticks from './Ticks';
import Total from './Total';

const watchBefore = store =>
    watchScope({
        store,
        stopScope: constants.DURING_PURCHASE,
        passScope: constants.BEFORE_PURCHASE,
        passFlag: 'proposalsReady',
    });

const watchDuring = store =>
    watchScope({
        store,
        stopScope: constants.STOP,
        passScope: constants.DURING_PURCHASE,
        passFlag: 'openContract',
    });

// Remember the last tick across watch calls without sharing it across engines.
const previousTicks = new WeakMap();
const watchScope = ({ store, stopScope, passScope, passFlag }) => {
    // in case watch is called after stop is fired
    if (store.getState().scope === stopScope) {
        return Promise.resolve(false);
    }
    return new Promise(resolve => {
        const unsubscribe = store.subscribe(() => {
            const newState = store.getState();

            // A purchase or settlement can change phase without a market tick.
            if (newState.scope === stopScope) {
                unsubscribe();
                resolve(false);
                return;
            }

            if (newState.newTick === previousTicks.get(store)) return;
            previousTicks.set(store, newState.newTick);

            if (newState.scope === passScope && newState[passFlag]) {
                unsubscribe();
                resolve(true);
            }
        });
    });
};

export default class TradeEngine extends Balance(Purchase(Sell(OpenContract(Proposal(Ticks(Total(class {}))))))) {
    constructor($scope) {
        super();
        this.observer = $scope.observer;
        this.$scope = $scope;
        this.observe();
        this.data = {
            contract: {},
            proposals: [],
        };
        this.subscription_id_for_accumulators = null;
        this.is_proposal_requested_for_accumulators = false;
        this.store = createStore(rootReducer, applyMiddleware(thunk));
    }

    init(...args) {
        const [token, options] = expectInitArg(args);
        const { rotationSymbols = [], ...tradeOptions } = options;
        const { symbol } = tradeOptions;

        this.initArgs = args;
        this.options = tradeOptions;
        this.rotationSymbols = rotationSymbols;
        this.rotationIndex = -1;
        this.lastRotatedContract = undefined;
        this.rotationAccount = api_base.account_info?.loginid;
        this.rotationConnection = api_base.api?.connection;
        this.startPromise = this.loginAndGetBalance(token);

        if (!this.rotationSymbols?.length && !this.checkTicksPromiseExists()) this.watchTicks(symbol);
    }

    async prepareMarket() {
        this.marketChanged = false;
        const symbols = this.rotationSymbols;
        const order = getRotationOrder(this.rotationAccount);
        if (order) {
            const response = order.contractId && await api_base.api.send({
                proposal_open_contract: 1,
                contract_id: order.contractId,
            });
            if (!response?.proposal_open_contract?.is_sold ||
                response.proposal_open_contract.contract_id !== order.contractId) {
                throw new Error(localize('A previous order is still open or its outcome is unconfirmed. Check your Deriv trade history.'));
            }
            releaseRotationOrder(this.rotationAccount, order);
        }
        if (!symbols?.length) return;
        if (symbols.length < 2) throw new Error(localize('Select at least two markets for rotation.'));
        if (this.contractId || this.rotationPurchasePending) {
            throw new Error(localize('The previous contract has not been confirmed as settled.'));
        }

        if (this.rotationIndex < 0) {
            for (const symbol of symbols) {
                if (this.$scope.stopped) return;
                const { contracts_for, error } = await api_base.api.send({ contracts_for: symbol });
                const available = contracts_for?.available;
                if (
                    error ||
                    !Array.isArray(available) ||
                    !this.options.contractTypes.every(type => available.some(contract => contract.contract_type === type))
                ) {
                    throw new Error(localize('The configured contract type is unavailable on {{symbol}}.', { symbol }));
                }
            }
        }

        const settled = this.isSold ? this.data.contract.contract_id : undefined;
        const next = nextRotationIndex(
            this.rotationIndex,
            symbols.length,
            Boolean(settled && settled !== this.lastRotatedContract)
        );
        if (next === this.rotationIndex || this.$scope.stopped) return;
        const symbol = symbols[next];
        await this.watchTicks(symbol, true);
        if (this.$scope.stopped) return;
        if (this.symbol !== symbol) throw new Error(localize('The selected market could not be loaded.'));
        this.options.symbol = symbol;
        this.rotationIndex = next;
        this.lastRotatedContract = settled;
        this.marketChanged = true;
        previousTicks.delete(this.store);
    }

    start(tradeOptions) {
        if (!this.options) {
            throw createError('NotInitialized', getLocalizedErrorMessage('NotInitialized'));
        }

        globalObserver.emit('bot.running');

        const validated_trade_options = this.validateTradeOptions(tradeOptions);

        this.tradeOptions = { ...validated_trade_options, symbol: this.options.symbol };
        this.store.dispatch(start());
        this.checkLimits(validated_trade_options);

        this.makeDirectPurchaseDecision();
    }

    loginAndGetBalance(token) {
        if (this.token === token) {
            return Promise.resolve();
        }
        // for strategies using total runs, GetTotalRuns function is trying to get loginid and it gets called before Proposals calls.
        // the below required loginid to be set in Proposal calls where loginAndGetBalance gets resolved.
        // Earlier this used to happen as soon as we get ticks_history response and by the time GetTotalRuns gets called we have required info.
        this.accountInfo = api_base.account_info;
        this.token = api_base.token;
        return new Promise(resolve => {
            // Try to recover from a situation where API doesn't give us a correct response on
            // "proposal_open_contract" which would make the bot run forever. When there's a "sell"
            // event, wait a couple seconds for the API to give us the correct "proposal_open_contract"
            // response, if there's none after x seconds. Send an explicit request, which _should_
            // solve the issue. This is a backup!
            const subscription = api_base.api.onMessage().subscribe(({ data }) => {
                if (data.msg_type === 'transaction' && data.transaction.action === 'sell') {
                    this.transaction_recovery_timeout = setTimeout(() => {
                        const { contract } = this.data;
                        const is_same_contract = contract.contract_id === data.transaction.contract_id;
                        const is_open_contract = contract.status === 'open';
                        if (is_same_contract && is_open_contract) {
                            doUntilDone(() => {
                                api_base.api.send({ proposal_open_contract: 1, contract_id: contract.contract_id });
                            }, ['PriceMoved']);
                        }
                    }, 1500);
                }
                resolve();
            });
            api_base.pushSubscription(subscription);
        });
    }

    observe() {
        this.observeOpenContract();
        this.observeBalance();
        this.observeProposals();
    }

    watch(watchName) {
        if (watchName === 'before') {
            return watchBefore(this.store);
        }
        return watchDuring(this.store);
    }

    makeDirectPurchaseDecision() {
        const { has_payout_block, is_basis_payout } = checkBlocksForProposalRequest();
        this.is_proposal_subscription_required = has_payout_block || is_basis_payout;

        if (this.is_proposal_subscription_required) {
            this.makeProposals({ ...this.options, ...this.tradeOptions });
            this.checkProposalReady();
        } else {
            this.store.dispatch(proposalsReady());
        }
    }
}
