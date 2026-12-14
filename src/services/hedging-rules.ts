export const HEDGE_DIRECTIONS = ['RUNHIGH', 'RUNLOW'] as const;
export type HedgeDirection = (typeof HEDGE_DIRECTIONS)[number];
export type HedgeOutcome = {
    profit: number;
    status: string;
    entry?: number;
    entryTime?: number;
    exit?: number;
    exitTime?: number;
};

export function hedgeAlignment(rise: HedgeOutcome, fall: HedgeOutcome) {
    const comparable = [rise.entry, rise.entryTime, rise.exit, rise.exitTime,
        fall.entry, fall.entryTime, fall.exit, fall.exitTime].every(Number.isFinite);
    if (!comparable) return 'unverified';
    return rise.entry === fall.entry && rise.entryTime === fall.entryTime &&
        rise.exit === fall.exit && rise.exitTime === fall.exitTime ? 'matched' : 'different';
}

export function nextHedgeStake(base: number, current: number, multiplier: number, precision: number,
    rise: HedgeOutcome, fall: HedgeOutcome) {
    if ([rise, fall].some(leg => leg.status === 'won' || leg.profit > 0)) return base;
    if ([rise, fall].every(leg => leg.status === 'lost' && leg.profit < 0)) {
        return Number((current * multiplier).toFixed(precision));
    }
    return current;
}

type SymbolRecord = {
    underlying_symbol?: string;
    symbol?: string;
    underlying_symbol_name?: string;
    underlying_symbol_display_name?: string;
    display_name?: string;
};
export type HedgeMarket = { symbol: string; name: string };

export function getHedgeMarkets(records: SymbolRecord[]): HedgeMarket[] {
    const markets = new Map<string, HedgeMarket>();
    for (const item of records) {
        const symbol = item.underlying_symbol ?? item.symbol;
        const name = item.underlying_symbol_name ?? item.underlying_symbol_display_name ?? item.display_name;
        if (typeof symbol === 'string' && typeof name === 'string' && /^Volatility\s+\d+/i.test(name)) {
            markets.set(symbol, { symbol, name });
        }
    }
    return [...markets.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}
