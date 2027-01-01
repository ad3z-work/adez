import { type Broker, request } from '../rise-fall/engine';
import { type analyse, qualifies, quote } from './strategy';

export async function enter(api: Broker, scan: ReturnType<typeof analyse>, stake: number, currency: string,
    active: () => boolean, submitting: () => void) {
    const { side, samples, time } = scan;
    const fresh = () => active() && Date.now() >= time * 1000 && Date.now() < (time + 10) * 1000;
    if (!side || !fresh()) return;
    const { proposal: p } = await request(api, quote(side, stake, currency));
    if (!p?.id || Number(p.ask_price) !== stake || p.date_expiry - p.date_start !== 300 ||
        !(Number(p.spot_time) >= time && Number(p.spot_time) < time + 10)) throw new Error('Invalid or stale quote.');
    if (!qualifies(samples[side], stake, Number(p.payout)) || !fresh()) return;
    submitting();
    const { buy } = await request(api, { buy: p.id, price: stake });
    if (!buy?.contract_id) throw new Error('Missing contract ID.');
    return { id: buy.contract_id, stake, side, time, market: 'Gold/USD' };
}
