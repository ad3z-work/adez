import Purchase from '../../trade/Purchase';
import { BEFORE_PURCHASE } from '../../trade/state/constants';
import { api_base } from '../../../api/api-base';

jest.mock('../../../api/api-base', () => ({ api_base: {} }));
jest.mock('../../utils/broadcast', () => ({
    contractStatus: jest.fn(),
    info: jest.fn(),
    log: jest.fn(),
}));
jest.mock('../../utils/helpers', () => ({}));

test('refreshes the next demo proposal while preserving the current buy payload', async () => {
    let confirm;
    const connection = {};
    const send = jest.fn(() => new Promise(resolve => { confirm = resolve; }));
    Object.assign(api_base, { api: { send, connection }, account_info: { loginid: 'VRTC12345' } });
    const Engine = Purchase(class {});
    const engine = Object.assign(new Engine(), {
        $scope: { stopped: false },
        options: {},
        rotationAccount: 'VRTC12345',
        rotationConnection: connection,
        accountInfo: api_base.account_info,
        is_proposal_subscription_required: true,
        store: { getState: () => ({ scope: BEFORE_PURCHASE }), dispatch: jest.fn() },
        selectProposal: () => ({ id: 'selected-quote', askPrice: 1 }),
        refreshProposalsDuringBuy: jest.fn(),
        trackPurchasedContract: jest.fn(),
        renewProposalsOnPurchase: jest.fn(),
        updateAndReturnTotalRuns: () => 1,
    });

    const order = engine.purchase('DIGITMATCH');

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ buy: 'selected-quote', price: 1 });
    expect(engine.refreshProposalsDuringBuy).toHaveBeenCalledTimes(1);
    expect(engine.store.dispatch).not.toHaveBeenCalled();

    confirm({ buy: { contract_id: 1, transaction_id: 2, buy_price: 1 } });
    await order;

    expect(engine.contractId).toBe(1);
    expect(engine.renewProposalsOnPurchase).not.toHaveBeenCalled();
});
