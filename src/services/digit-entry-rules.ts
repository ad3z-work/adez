export const DIGIT_ENTRY_CONTRACTS = {
    DIGITEVEN: 'Even',
    DIGITODD: 'Odd',
    DIGITOVER: 'Over 4',
    DIGITUNDER: 'Under 5',
} as const;

export type DigitContract = keyof typeof DIGIT_ENTRY_CONTRACTS;

export function matchesDigitContract(contract: DigitContract, digit: number | undefined): digit is number {
    if (digit === undefined || !Number.isInteger(digit) || digit < 0 || digit > 9) return false;
    switch (contract) {
        case 'DIGITEVEN': return digit % 2 === 0;
        case 'DIGITODD': return digit % 2 === 1;
        case 'DIGITOVER': return digit > 4;
        case 'DIGITUNDER': return digit < 5;
    }
}

export type DigitEntryStreaks = {
    currentWins: number;
    currentLosses: number;
    longestWins: number;
    longestLosses: number;
};

export function recordDigitEntryStreak(streaks: DigitEntryStreaks, profit: number): DigitEntryStreaks {
    const currentWins = profit > 0 ? streaks.currentWins + 1 : 0;
    const currentLosses = profit < 0 ? streaks.currentLosses + 1 : 0;
    return {
        currentWins,
        currentLosses,
        longestWins: Math.max(streaks.longestWins, currentWins),
        longestLosses: Math.max(streaks.longestLosses, currentLosses),
    };
}

export function isVolatilityIndex(symbol: string, name?: string): boolean {
    return /^(?:R_\d+|1HZ\d+V)$/i.test(symbol) ||
        /^Volatility\s+\d+\s*(?:\(1s\)\s*)?Index$/i.test(name ?? '');
}

export function nextParityStreak(contract: DigitContract, digit: number, streak: number): number {
    return matchesDigitContract(contract, digit) ? Math.min(3, streak + 1) : 0;
}

export function readLastDigit(price: number | string | undefined, precision: number | undefined) {
    if (price == null || precision == null || !Number.isInteger(precision) || precision < 0 || precision > 12) return;
    if (typeof price === 'string' && !price.trim()) return;
    const quote = Number(price);
    if (!Number.isFinite(quote) || quote <= 0 || quote >= 1e21) return;
    return Number(quote.toFixed(precision).slice(-1));
}

export function digitEntryStake(base: number, multiplier: number, losses: number, after: number, precision: number): number {
    const raw = base * multiplier ** Math.max(0, losses - after + 1);
    return Number(raw.toFixed(precision));
}

export function digitEntryOrder(contract: DigitContract, symbol: string, stake: number, currency: string) {
    return {
        buy: '1',
        price: stake,
        parameters: {
            contract_type: contract,
            underlying_symbol: symbol,
            amount: stake,
            basis: 'stake',
            duration: 1,
            duration_unit: 't',
            currency,
            ...(contract === 'DIGITOVER' ? { barrier: '4' } : contract === 'DIGITUNDER' ? { barrier: '5' } : {}),
        },
    };
}
