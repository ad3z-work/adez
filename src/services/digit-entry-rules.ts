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

export const DEFAULT_PARITY_STREAK = 3;
export const MAX_PARITY_STREAK = 10;

export function consecutiveSignalContract(contract: DigitContract, reverse = false): DigitContract {
    if (!reverse) return contract;
    if (contract === 'DIGITEVEN') return 'DIGITODD';
    if (contract === 'DIGITODD') return 'DIGITEVEN';
    if (contract === 'DIGITOVER') return 'DIGITUNDER';
    if (contract === 'DIGITUNDER') return 'DIGITOVER';
    return contract;
}

export function digitParityContract(digit: number): 'DIGITEVEN' | 'DIGITODD' {
    return digit % 2 === 0 ? 'DIGITEVEN' : 'DIGITODD';
}

export function nextParityStreak(contract: DigitContract, digit: number, streak: number, target = DEFAULT_PARITY_STREAK): number {
    return matchesDigitContract(contract, digit) ? Math.min(target, streak + 1) : 0;
}

export function readLastDigit(price: number | string | undefined, precision: number | undefined) {
    if (price == null || precision == null || !Number.isInteger(precision) || precision < 0 || precision > 12) return;
    if (typeof price === 'string' && !price.trim()) return;
    const quote = Number(price);
    if (!Number.isFinite(quote) || quote <= 0 || quote >= 1e21) return;
    return Number(quote.toFixed(precision).slice(-1));
}

export function estimatedLossStreak(confirmedLosses: number, estimates: Iterable<boolean | undefined>): number {
    let losses = confirmedLosses;
    for (const won of estimates) {
        if (won === true) losses = 0;
        else if (won === false) losses += 1;
    }
    return losses;
}

export function digitEntryStake(base: number, multiplier: number, losses: number, after: number, precision: number): number {
    const scale = 10 ** precision;
    const units = base * multiplier ** Math.max(0, losses - after + 1) * scale;
    if (units > Number.MAX_SAFE_INTEGER) return Infinity;
    const tolerance = Math.min(1e-7, units * Number.EPSILON * 2);
    return Math.round(units + tolerance) / scale;
}

// A pending contract may reset or extend the loss streak. Submit only when both
// possibilities produce the same currency-rounded stake.
export function fastEntryStake(
    base: number, multiplier: number, after: number, precision: number, confirmed: number,
    pending: Iterable<{ won?: boolean; settled?: boolean }>
): number | undefined {
    if (multiplier === 1) return digitEntryStake(base, multiplier, 0, after, precision);
    let low = confirmed;
    let high = confirmed;
    for (const result of pending) {
        if (result.won === true) {
            low = high = 0;
        } else if (result.won === false) {
            low++;
            high++;
        } else if (!result.settled) {
            low = 0;
            high++;
        }
    }
    const stake = digitEntryStake(base, multiplier, low, after, precision);
    return low === high || stake === digitEntryStake(base, multiplier, high, after, precision) ? stake : undefined;
}

export function remainingStakeBudget(stopLoss: number, profit: number, outstanding: Iterable<number>, precision: number): number {
    const scale = 10 ** precision;
    const budget = Math.floor(stopLoss * scale + 1e-8) + Math.floor(profit * scale + 1e-8);
    let reserved = 0;
    for (const stake of outstanding) reserved += Math.ceil(stake * scale - 1e-8);
    if (!Number.isSafeInteger(budget) || !Number.isSafeInteger(reserved)) return 0;
    return Math.max(0, budget - reserved) / scale;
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
