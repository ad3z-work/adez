import { isDemoAccount } from '@/utils/account-helpers';
import { LogTypes } from '../../../constants/messages';
import { api_base } from '../../api/api-base';
import { contractStatus, info, log } from '../utils/broadcast';
import { doUntilDone, getUUID, recoverFromError, tradeOptionToBuy } from '../utils/helpers';
import { getRotationOrder, releaseRotationOrder, reserveRotationOrder } from '../utils/market-rotation';
import { localize } from '@deriv-com/translations';
import { purchaseSuccessful } from './state/actions';
import { BEFORE_PURCHASE } from './state/constants';

export default Engine =>
    class Purchase extends Engine {
        purchaseRetryIndex = 0;
        purchaseReference;

        purchase(contract_type) {
            // Prevent calling purchase twice
            if (this.store.getState().scope !== BEFORE_PURCHASE || this.rotationPurchasePending) {
                return Promise.resolve();
            }
            if (getRotationOrder(this.rotationAccount)) {
                return Promise.reject(new Error(localize('A previous order is still unresolved.')));
            }

            const renewWhileBuying =
                this.is_proposal_subscription_required &&
                !this.rotationSymbols?.length &&
                !this.options.timeMachineEnabled &&
                isDemoAccount(this.rotationAccount);

            const onSuccess = response => {
                // Don't unnecessarily send a forget request for a purchased contract.
                const { buy } = response;

                contractStatus({
                    id: 'contract.purchase_received',
                    data: buy.transaction_id,
                    buy,
                });

                this.contractId = buy.contract_id;
                this.trackPurchasedContract(buy, contract_type);
                this.rotationPurchasePending = false;
                this.store.dispatch(purchaseSuccessful());

                if (this.is_proposal_subscription_required && !this.rotationSymbols?.length && !renewWhileBuying) {
                    this.renewProposalsOnPurchase();
                }

                this.purchaseRetryIndex = 0;
                log(LogTypes.PURCHASE, { transaction_id: buy.transaction_id });
                info({
                    accountID: this.accountInfo.loginid,
                    totalRuns: this.updateAndReturnTotalRuns(),
                    transaction_ids: { buy: buy.transaction_id },
                    contract_type,
                    buy_price: buy.buy_price,
                });
            };

            if (this.is_proposal_subscription_required) {
                const { id, askPrice } = this.selectProposal(contract_type);

                const action = () => api_base.api.send({ buy: id, price: askPrice });

                this.isSold = false;

                contractStatus({
                    id: 'contract.purchase_sent',
                    data: askPrice,
                });

                if (renewWhileBuying) {
                    return this.submitGuardedPurchase(
                        () => {
                            const pending = action();
                            this.refreshProposalsDuringBuy();
                            return pending;
                        },
                        onSuccess
                    );
                }
                if (this.rotationSymbols?.length) return this.submitGuardedPurchase(action, onSuccess);

                if (!this.options.timeMachineEnabled) {
                    return doUntilDone(action).then(onSuccess);
                }

                return recoverFromError(
                    action,
                    (errorCode, makeDelay) => {
                        // if disconnected no need to resubscription (handled by live-api)
                        if (errorCode !== 'DisconnectError') {
                            this.renewProposalsOnPurchase();
                        } else {
                            this.clearProposals();
                        }

                        const unsubscribe = this.store.subscribe(() => {
                            const { scope, proposalsReady } = this.store.getState();
                            if (scope === BEFORE_PURCHASE && proposalsReady) {
                                makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                                unsubscribe();
                            }
                        });
                    },
                    ['PriceMoved', 'InvalidContractProposal'],
                    this.purchaseRetryIndex++
                ).then(onSuccess);
            }
            const trade_option = tradeOptionToBuy(contract_type, this.tradeOptions);
            const action = () => api_base.api.send(trade_option);

            this.isSold = false;

            contractStatus({
                id: 'contract.purchase_sent',
                data: this.tradeOptions.amount,
            });

            if (this.rotationSymbols?.length) return this.submitGuardedPurchase(action, onSuccess);

            if (!this.options.timeMachineEnabled) {
                return doUntilDone(action).then(onSuccess);
            }

            return recoverFromError(
                action,
                (errorCode, makeDelay) => {
                    if (errorCode === 'DisconnectError') {
                        this.clearProposals();
                    }
                    const unsubscribe = this.store.subscribe(() => {
                        const { scope } = this.store.getState();
                        if (scope === BEFORE_PURCHASE) {
                            makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                            unsubscribe();
                        }
                    });
                },
                ['PriceMoved', 'InvalidContractProposal'],
                this.purchaseRetryIndex++
            ).then(onSuccess);
        }

        async submitGuardedPurchase(action, onSuccess) {
            if (this.$scope.stopped || !this.rotationAccount || this.rotationConnection !== api_base.api?.connection ||
                this.rotationAccount !== api_base.account_info?.loginid) {
                throw new Error(localize('The trading account connection changed. Restart the bot to continue.'));
            }
            const order = reserveRotationOrder(this.rotationAccount);
            if (!order) throw new Error(localize('A previous order is still unresolved.'));
            this.rotationPurchasePending = true;
            let response;
            try {
                response = await action();
            } catch (failure) {
                if (failure?.msg_type === 'buy' && failure?.echo_req?.buy && failure?.error) {
                    releaseRotationOrder(this.rotationAccount, order);
                }
                throw failure;
            }
            if (response?.error) {
                releaseRotationOrder(this.rotationAccount, order);
                throw response.error;
            }
            if (!response?.buy?.contract_id) throw new Error(localize('Deriv did not confirm the purchase.'));
            order.contractId = response.buy.contract_id;
            if (!this.$scope.stopped) onSuccess(response);
        }

        getPurchaseReference = () => this.purchaseReference;
        regeneratePurchaseReference = () => {
            this.purchaseReference = getUUID();
        };
    };
