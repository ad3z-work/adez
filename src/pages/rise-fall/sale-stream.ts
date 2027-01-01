import type { Broker, Reply } from './engine';

type Stream = Broker & {
    onMessage(): { subscribe(callback: (event: { data: Reply }) => void): { unsubscribe(): void } };
};

// Bind cleanup to the original socket, even if the account reconnects during the contract.
export function watchSale(connection: unknown, id: number, receive: (data: Reply) => void) {
    const api = connection as Stream;
    let listener: { unsubscribe(): void } | undefined;
    let subscription: string | undefined;
    let closed = false;
    function forget() {
        if (!subscription) return;
        const key = subscription;
        subscription = undefined;
        void Promise.resolve().then(() => api.send({ forget: key })).catch(() => undefined);
    }
    function close() {
        if (closed) return;
        closed = true;
        try {
            listener?.unsubscribe();
        } finally {
            forget();
        }
    }
    try {
        listener = api.onMessage().subscribe(({ data }) => {
            if (!closed && String(data?.proposal_open_contract?.contract_id) === String(id)) receive(data);
        });
        void api.send({ proposal_open_contract: 1, contract_id: id, subscribe: 1 }).then(data => {
            subscription = data.subscription?.id;
            if (closed) forget();
            else if (!data.error) receive(data);
        }).catch(close);
    } catch {
        // Polling at expiry remains available when subscriptions are unsupported.
        close();
    }
    return close;
}
