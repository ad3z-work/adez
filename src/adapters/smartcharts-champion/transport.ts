/**
 * Transport layer wrapper for SmartCharts Champion Adapter
 * Wraps the existing chart_api.api to match the TTransport interface
 */

import chart_api from '@/external/bot-skeleton/services/api/chart-api';
import type { TTransport } from './types';

type ChartSubscription = {
    streamType: string;
    dispose: () => void;
};

export function createTransport(): TTransport {
    const subscriptions = new Map<string, ChartSubscription>();
    let nextId = 0;

    const unsubscribe = (id: string) => {
        const subscription = subscriptions.get(id);
        if (!subscription) return;
        subscriptions.delete(id);
        subscription.dispose();
    };

    return {
        async send(request) {
            if (!chart_api.api) {
                await chart_api.init();
            }
            return chart_api.api.send(request);
        },

        subscribe(request, callback) {
            const api = chart_api.api;
            if (!api) {
                throw new Error('Chart API not initialized');
            }

            const localId = `chart-${++nextId}`;
            let serverId: string | undefined;

            // The socket is shared. Only the reply to our own request can identify this stream.
            const listener = api.onMessage()?.subscribe(({ data }: { data: { subscription?: { id?: string } } }) => {
                if (serverId && data?.subscription?.id === serverId && subscriptions.has(localId)) {
                    callback(data);
                }
            });

            const forget = async (id: string) => {
                try {
                    await api.forget(id);
                } catch (error) {
                    console.warn('[SmartCharts Transport] Failed to forget subscription', error);
                }
            };

            subscriptions.set(localId, {
                streamType: request.style ?? 'ticks',
                dispose() {
                    listener?.unsubscribe();
                    if (serverId) void forget(serverId);
                },
            });

            const start = async () => {
                try {
                    const response = await api.send({ ...request, subscribe: 1 });
                    const id = response?.subscription?.id;
                    if (typeof id !== 'string' || !id) {
                        throw new Error('Missing chart subscription ID');
                    }
                    if (!subscriptions.has(localId)) {
                        // The chart was closed or replaced before the acknowledgement arrived.
                        void forget(id);
                        return;
                    }
                    serverId = id;
                    callback(response);
                } catch (error) {
                    if (!subscriptions.has(localId)) return;
                    unsubscribe(localId);
                    console.error('[SmartCharts Transport] Subscription failed', error);
                }
            };
            void start();
            return localId;
        },

        unsubscribe,

        unsubscribeAll(msgType) {
            subscriptions.forEach(({ streamType }, id) => {
                if (!msgType || streamType === msgType) unsubscribe(id);
            });
        },
    };
}
