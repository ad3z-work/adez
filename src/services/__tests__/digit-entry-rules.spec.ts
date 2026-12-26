import { digitEntryOrder, digitEntryStake, isVolatilityIndex, matchesDigitContract, readLastDigit, recordDigitEntryStreak, remainingStakeBudget, type DigitContract } from '../digit-entry-rules';

test('rounds martingale stakes to currency precision and reserves outstanding fractions conservatively', () => {
    expect(digitEntryStake(1, 2.005, 1, 1, 2)).toBe(2.01);
    expect(digitEntryStake(1, 10, 400, 1, 2)).toBe(Infinity);
    expect(remainingStakeBudget(1, -0.1 - 0.2, [0.1, 0.2], 2)).toBe(0.4);
    expect(remainingStakeBudget(1, -0.001, [0.201], 2)).toBe(0.78);
    expect(remainingStakeBudget(1, -0.8, [0.3], 2)).toBe(0);
});

test.each<[DigitContract, number[]]>([
    ['DIGITEVEN', [0, 2, 4, 6, 8]],
    ['DIGITODD', [1, 3, 5, 7, 9]],
    ['DIGITOVER', [5, 6, 7, 8, 9]],
    ['DIGITUNDER', [0, 1, 2, 3, 4]],
])('requires a known previous digit that matches %s', (contract, accepted) => {
    const digits = Array.from({ length: 10 }, (_, digit) => digit);
    expect(digits.filter(digit => matchesDigitContract(contract, digit))).toEqual(accepted);
    expect(matchesDigitContract(contract, undefined)).toBe(false);
});

test('keeps independent longest win and loss streaks and breaks a run on a flat result', () => {
    const initial = { currentWins: 0, currentLosses: 0, longestWins: 0, longestLosses: 0 };
    const result = [1, 1, -1, -1, -1, 0, -1, 1, 1, 0, 1].reduce(recordDigitEntryStreak, initial);
    expect(result).toEqual({ currentWins: 1, currentLosses: 0, longestWins: 2, longestLosses: 3 });
});

test('accepts regular and one-second Volatility indices and rejects unrelated markets', () => {
    expect(isVolatilityIndex('R_100')).toBe(true);
    expect(isVolatilityIndex('1HZ100V')).toBe(true);
    expect(isVolatilityIndex('NEW_SYMBOL', 'Volatility 15 (1s) Index')).toBe(true);
    expect(isVolatilityIndex('BOOM1000', 'Boom 1000 Index')).toBe(false);
});

test('uses Deriv precision including trailing zeros', () => {
    expect(readLastDigit('123.4', 2)).toBe(0);
    expect(readLastDigit('123.44', 2)).toBe(4);
    expect(readLastDigit('123.44', undefined)).toBeUndefined();
});

test('uses one-tick contracts and keeps the trigger digit separate from the barrier', () => {
    expect(digitEntryOrder('DIGITEVEN', 'R_10', 1, 'USD').parameters).toEqual({
        contract_type: 'DIGITEVEN', underlying_symbol: 'R_10', amount: 1, basis: 'stake', duration: 1, duration_unit: 't', currency: 'USD',
    });
    expect(digitEntryOrder('DIGITOVER', 'R_25', 1, 'USD').parameters.barrier).toBe('4');
    expect(digitEntryOrder('DIGITUNDER', 'R_25', 1, 'USD').parameters.barrier).toBe('5');
});

test('scales from the chosen consecutive-loss threshold and rounds to currency precision', () => {
    expect(digitEntryStake(1, 2.2, 1, 2, 2)).toBe(1);
    expect(digitEntryStake(1, 2.2, 2, 2, 2)).toBe(2.2);
    expect(digitEntryStake(1, 2.2, 3, 2, 2)).toBe(4.84);
    expect(digitEntryStake(1, 2.2, 0, 2, 2)).toBe(1);
});
