export const HEDGE_CONTRACTS = {
    only: [
        { contract_type: 'RUNHIGH', duration: 3, label: 'Only Ups (3 ticks)' },
        { contract_type: 'RUNLOW', duration: 2, label: 'Only Downs (2 ticks)' },
    ],
    riseFall: [
        { contract_type: 'CALL', duration: 2, label: 'Rise (2 ticks)' },
        { contract_type: 'PUT', duration: 2, label: 'Fall (2 ticks)' },
    ],
} as const;
export type HedgeMode = keyof typeof HEDGE_CONTRACTS;
export type HedgeOutcome = {
    profit: number;
    status: string;
    entry?: number;
    entryTime?: number;
    exit?: number;
    exitTime?: number;
};

export function hedgeAlignment(rise: HedgeOutcome, fall: HedgeOutcome) {
    const comparable = [rise.entry, rise.entryTime, fall.entry, fall.entryTime].every(Number.isFinite);
    if (!comparable) return 'unverified';
    return rise.entry === fall.entry && rise.entryTime === fall.entryTime ? 'matched' : 'different';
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

export function isHedgeMarketForMode(market: HedgeMarket, mode: HedgeMode): boolean {
    return mode === 'riseFall' ? /^Step Index(?:\s+\d+)?$/i.test(market.name) : /^Volatility\s+\d+/i.test(market.name);
}

export function getHedgeMarkets(records: SymbolRecord[], mode: HedgeMode = 'only'): HedgeMarket[] {
    const markets = new Map<string, HedgeMarket>();
    for (const item of records) {
        const symbol = item.underlying_symbol ?? item.symbol;
        const name = item.underlying_symbol_name ?? item.underlying_symbol_display_name ?? item.display_name;
        if (typeof symbol === 'string' && typeof name === 'string' && isHedgeMarketForMode({ symbol, name }, mode)) {
            markets.set(symbol, { symbol, name });
        }
    }
    return [...markets.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}
