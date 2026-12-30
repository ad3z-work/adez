import TradingTimes from '@/external/bot-skeleton/services/api/trading-times';

jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({ api_base: {} }));
jest.mock('@/components/shared/utils/common-data', () => ({}));

test('a silent socket cannot hold the market schedule open indefinitely', async () => {
    jest.useFakeTimers();
    try {
        const schedule = Object.create(TradingTimes.prototype);
        schedule.ws = { send: jest.fn(() => new Promise(() => undefined)) };
        schedule.last_update_moment = { format: () => '2026-12-30' };
        schedule.server_time = { local: () => ({ toDate: () => new Date() }) };
        schedule.setTradingTimes = jest.fn();
        const load = schedule.updateTradingTimes();
        await jest.advanceTimersByTimeAsync(5000);
        await load;
        expect(schedule.setTradingTimes).toHaveBeenCalledTimes(1);
        expect(schedule.ws.send).toHaveBeenCalledTimes(1);
    } finally {
        jest.useRealTimers();
    }
});
