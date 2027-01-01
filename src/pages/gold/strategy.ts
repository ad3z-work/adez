import type { Candle } from '../forex/analysis';
import type { Direction } from '../rise-fall/engine';

export const symbol = 'frxXAUUSD';
export type Sample = { wins: number; count: number };

// At index i only the previous twenty completed candles are known.
function signal(bars: Candle[], i: number): Direction | undefined {
    if (i < 20 || bars[i].epoch - bars[i - 20].epoch !== 6000) return;
    let recent = 0, earlier = 0;
    for (let j = i - 20; j < i; j++) {
        if (bars[j + 1].epoch - bars[j].epoch !== 300) return;
        if (j < i - 5) earlier += bars[j].close;
        else recent += bars[j].close;
    }
    const last = bars[i - 1];
    if (recent * 3 > earlier && last.close > last.open) return 'Rise';
    if (recent * 3 < earlier && last.close < last.open) return 'Fall';
}

export function analyse(bars: Candle[]) {
    const index = bars.length - 1;
    const samples = { Rise: [{ wins: 0, count: 0 }, { wins: 0, count: 0 }],
        Fall: [{ wins: 0, count: 0 }, { wins: 0, count: 0 }] };
    for (let i = 20; i < index; i++) {
        const side = signal(bars, i);
        if (!side || bars[i + 1].epoch !== bars[i].epoch + 300) continue;
        const group = samples[side][i < Math.floor(index / 2) ? 0 : 1];
        group.count++;
        const change = bars[i].close - bars[i].open;
        if (side === 'Rise' ? change > 0 : change < 0) group.wins++;
    }
    return { samples, side: signal(bars, index), time: bars[index]?.epoch };
}

// Wilson lower bound is a screening heuristic. Serial dependence can invalidate nominal coverage.
export function lower({ wins, count }: Sample) {
    if (!count) return 0;
    const p = wins / count, z = 1.96;
    return (p + z * z / (2 * count) - z * Math.sqrt((p * (1 - p) + z * z / (4 * count)) / count)) /
        (1 + z * z / count);
}

export function qualifies(samples: Sample[], cost: number, payout: number) {
    return samples.length === 2 && cost > 0 && Number.isFinite(payout) && payout > cost &&
        samples.every(group => group.count >= 100 && lower(group) > cost / payout);
}

export function quote(side: Direction, amount: number, currency: string) {
    return { proposal: 1, underlying_symbol: symbol, contract_type: side === 'Rise' ? 'CALL' : 'PUT',
        amount, currency, basis: 'stake', duration: 5, duration_unit: 'm' };
}
