/**
 * Unit tests for Transport Layer
 * Tests the transport wrapper around chart_api
 */

import chart_api from '@/external/bot-skeleton/services/api/chart-api';
import { createTransport } from '../transport';

// Mock chart_api
jest.mock('@/external/bot-skeleton/services/api/chart-api', () => ({
    __esModule: true,
    default: {
        api: null,
        init: jest.fn(),
    },
}));

describe('Transport Layer', () => {
    let mockApi: any;

    beforeEach(() => {
        jest.clearAllMocks();

        // Create mock API with RxJS-like observable
        mockApi = {
            send: jest.fn(),
            onMessage: jest.fn(),
            forget: jest.fn(),
            forgetAll: jest.fn(),
        };

        // Set up chart_api.api
        chart_api.api = mockApi;
    });

    afterEach(() => {
        chart_api.api = null;
    });

    describe('createTransport', () => {
        it('should create transport instance', () => {
            const transport = createTransport();

            expect(transport).toBeDefined();
            expect(transport.send).toBeInstanceOf(Function);
            expect(transport.subscribe).toBeInstanceOf(Function);
            expect(transport.unsubscribe).toBeInstanceOf(Function);
            expect(transport.unsubscribeAll).toBeInstanceOf(Function);
        });
    });

    describe('send', () => {
        it('should send API request', async () => {
            const mockResponse = { tick: { quote: 100.5 } };
            mockApi.send.mockResolvedValue(mockResponse);

            const transport = createTransport();
            const request = { ticks: 'R_50' };

            const result = await transport.send(request);

            expect(mockApi.send).toHaveBeenCalledWith(request);
            expect(result).toEqual(mockResponse);
        });

        it('should initialize API if not available', async () => {
            chart_api.api = null;
            const mockResponse = { tick: { quote: 100.5 } };

            (chart_api.init as jest.Mock).mockResolvedValue(undefined);

            // After init, set up the API
            (chart_api.init as jest.Mock).mockImplementation(() => {
                chart_api.api = mockApi;
                mockApi.send.mockResolvedValue(mockResponse);
                return Promise.resolve();
            });

            const transport = createTransport();
            const request = { ticks: 'R_50' };

            const result = await transport.send(request);

            expect(chart_api.init).toHaveBeenCalled();
            expect(result).toEqual(mockResponse);
        });

        it('should handle send errors', async () => {
            const error = new Error('Network error');
            mockApi.send.mockRejectedValue(error);

            const transport = createTransport();
            const request = { ticks: 'R_50' };

            await expect(transport.send(request)).rejects.toThrow('Network error');
        });
    });

    describe('subscribe', () => {
        it('should subscribe to streaming data', () => {
            const mockSubscription = {
                unsubscribe: jest.fn(),
            };

            const mockMessageObservable = {
                subscribe: jest.fn().mockReturnValue(mockSubscription),
            };

            mockApi.onMessage.mockReturnValue(mockMessageObservable);
            mockApi.send.mockResolvedValue({
                subscription: { id: 'sub-123' },
                tick: { quote: 100.5 },
            });

            const transport = createTransport();
            const callback = jest.fn();
            const request = { ticks: 'R_50', subscribe: 1 };

            const subscriptionId = transport.subscribe(request, callback);

            expect(subscriptionId).toBeDefined();
            expect(typeof subscriptionId).toBe('string');
            expect(mockApi.onMessage).toHaveBeenCalled();
            expect(mockMessageObservable.subscribe).toHaveBeenCalled();
        });

        it('should throw error if API not initialized', () => {
            chart_api.api = null;

            const transport = createTransport();
            const callback = jest.fn();
            const request = { ticks: 'R_50', subscribe: 1 };

            expect(() => transport.subscribe(request, callback)).toThrow('Chart API not initialized');
        });

        it('routes only the acknowledged stream and delivers the initial quote once', async () => {
            const subscribe = jest.fn().mockReturnValue({ unsubscribe: jest.fn() });
            mockApi.onMessage.mockReturnValue({ subscribe });
            const initial = { subscription: { id: 'mine' }, tick: { quote: 101 } };
            const other = { subscription: { id: 'other' }, tick: { quote: 201 } };
            const update = { subscription: { id: 'mine' }, tick: { quote: 102 } };
            mockApi.send.mockResolvedValue(initial);

            const transport = createTransport();
            const callback = jest.fn();
            const id = transport.subscribe({ ticks: 'R_50' }, callback);
            const [onMessage] = subscribe.mock.calls[0];

            // The socket broadcasts both messages before the send promise resolves.
            onMessage({ data: other });
            onMessage({ data: initial });
            expect(callback).not.toHaveBeenCalled();
            await Promise.resolve();

            onMessage({ data: other });
            onMessage({ data: update });
            transport.unsubscribe(id);
            onMessage({ data: update });

            expect(callback.mock.calls).toEqual([[initial], [update]]);
            expect(mockApi.forget.mock.calls).toEqual([['mine']]);
        });

        it.each(['rejected', 'missing ID', 'synchronous error'])('removes the listener on %s', async failure => {
            const listener = { unsubscribe: jest.fn() };
            mockApi.onMessage.mockReturnValue({ subscribe: () => listener });
            if (failure === 'rejected') {
                mockApi.send.mockRejectedValue(new Error('Subscription failed'));
            } else if (failure === 'missing ID') {
                mockApi.send.mockResolvedValue({ candles: [] });
            } else {
                mockApi.send.mockImplementation(() => {
                    throw new Error('Socket closed');
                });
            }

            const transport = createTransport();
            const callback = jest.fn();
            transport.subscribe({ ticks: 'R_50' }, callback);
            await Promise.resolve();

            expect(listener.unsubscribe).toHaveBeenCalledTimes(1);
            expect(callback).not.toHaveBeenCalled();
            expect(mockApi.forget).not.toHaveBeenCalled();
        });
    });

    describe('unsubscribe', () => {
        it('forgets the stream once on its original connection after reconnecting', async () => {
            const listener = { unsubscribe: jest.fn() };
            mockApi.onMessage.mockReturnValue({ subscribe: () => listener });
            mockApi.send.mockResolvedValue({ subscription: { id: 'sub-123' } });

            const transport = createTransport();
            const id = transport.subscribe({ ticks: 'R_50' }, jest.fn());
            await Promise.resolve();
            const replacement = { ...mockApi, forget: jest.fn() };
            chart_api.api = replacement;
            transport.unsubscribe(id);
            transport.unsubscribe(id);

            expect(listener.unsubscribe).toHaveBeenCalledTimes(1);
            expect(mockApi.forget.mock.calls).toEqual([['sub-123']]);
            expect(replacement.forget).not.toHaveBeenCalled();
        });

        it('releases a late acknowledgement on the original API without calling back', async () => {
            const listener = { unsubscribe: jest.fn() };
            mockApi.onMessage.mockReturnValue({ subscribe: () => listener });
            mockApi.send.mockResolvedValue({ subscription: { id: 'late' } });
            const transport = createTransport();
            const callback = jest.fn();
            transport.subscribe({ ticks_history: 'frxEURUSD', style: 'candles', granularity: 300 }, callback);

            transport.unsubscribeAll();
            expect(listener.unsubscribe).toHaveBeenCalledTimes(1);
            const replacement = { ...mockApi, forget: jest.fn() };
            chart_api.api = replacement;
            await Promise.resolve();

            expect(callback).not.toHaveBeenCalled();
            expect(mockApi.forget.mock.calls).toEqual([['late']]);
            expect(replacement.forget).not.toHaveBeenCalled();
            expect(mockApi.forgetAll).not.toHaveBeenCalled();
        });

        it('should handle unsubscribe for non-existent subscription', () => {
            expect(() => createTransport().unsubscribe('non-existent-id')).not.toThrow();
        });
    });

    describe('unsubscribeAll', () => {
        it('cleans up only the requested chart streams and preserves other transports on the same API', async () => {
            const listeners = Array.from({ length: 3 }, () => ({ unsubscribe: jest.fn() }));
            const subscribe = jest.fn();
            for (const listener of listeners) subscribe.mockReturnValueOnce(listener);
            mockApi.onMessage.mockReturnValue({ subscribe });
            for (const id of ['tick', 'candle', 'other-chart']) {
                mockApi.send.mockResolvedValueOnce({ subscription: { id } });
            }
            const transport = createTransport();
            const other = createTransport();
            transport.subscribe({ ticks: 'R_50' }, jest.fn());
            transport.subscribe({ ticks_history: 'frxEURUSD', style: 'candles', granularity: 300 }, jest.fn());
            other.subscribe({ ticks: 'R_100' }, jest.fn());
            await Promise.resolve();

            transport.unsubscribeAll('candles');
            expect(mockApi.forget.mock.calls).toEqual([['candle']]);
            expect(listeners[0].unsubscribe).not.toHaveBeenCalled();
            expect(listeners[1].unsubscribe).toHaveBeenCalledTimes(1);

            transport.unsubscribeAll();
            expect(mockApi.forget.mock.calls).toEqual([['candle'], ['tick']]);
            expect(listeners[0].unsubscribe).toHaveBeenCalledTimes(1);
            expect(listeners[2].unsubscribe).not.toHaveBeenCalled();
            expect(mockApi.forgetAll).not.toHaveBeenCalled();
            other.unsubscribeAll();
            expect(mockApi.forget).toHaveBeenLastCalledWith('other-chart');
        });

        it('should handle unsubscribeAll when API not available', () => {
            chart_api.api = null;
            expect(() => createTransport().unsubscribeAll()).not.toThrow();
        });
    });
});
