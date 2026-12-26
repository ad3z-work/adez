import { consecutiveSignalContract, digitEntryStake, digitParityContract, estimatedLossStreak, nextParityStreak } from '../digit-entry-rules';

test('Both maps matching digits to the correct order contract in either direction', () => {
    expect([0, 9].map(digit => consecutiveSignalContract(digitParityContract(digit))))
        .toEqual(['DIGITEVEN', 'DIGITODD']);
    expect([0, 9].map(digit => consecutiveSignalContract(digitParityContract(digit), true)))
        .toEqual(['DIGITODD', 'DIGITEVEN']);
});

test('sizes the next order from observed losses and resets on an observed win', () => {
    const losses = estimatedLossStreak(0, [false, undefined]);
    expect(digitEntryStake(1, 2, losses, 1, 2)).toBe(2);
    expect(estimatedLossStreak(2, [false, true, false])).toBe(1);
    expect(estimatedLossStreak(2, [undefined])).toBe(2);
});

test('a later win resets an earlier estimated loss in submission order', () => {
    expect(estimatedLossStreak(2, [false, true])).toBe(0);
    expect(estimatedLossStreak(2, [true, false])).toBe(1);
    expect(digitEntryStake(1, 2, estimatedLossStreak(2, [false, true]), 1, 2)).toBe(1);
});

test('maps both contracts to the selected streak direction', () => {
    expect(consecutiveSignalContract('DIGITEVEN')).toBe('DIGITEVEN');
    expect(consecutiveSignalContract('DIGITODD')).toBe('DIGITODD');
    expect(consecutiveSignalContract('DIGITEVEN', true)).toBe('DIGITODD');
    expect(consecutiveSignalContract('DIGITODD', true)).toBe('DIGITEVEN');
    expect(consecutiveSignalContract('DIGITOVER', true)).toBe('DIGITUNDER');
    expect(consecutiveSignalContract('DIGITUNDER', true)).toBe('DIGITOVER');
});

test('counts Over 4 and Under 5 streaks on opposite sides of the 4/5 boundary', () => {
    expect(nextParityStreak('DIGITOVER', 5, 2)).toBe(3);
    expect(nextParityStreak('DIGITOVER', 4, 2)).toBe(0);
    expect(nextParityStreak('DIGITUNDER', 4, 2)).toBe(3);
    expect(nextParityStreak('DIGITUNDER', 5, 2)).toBe(0);
});

test('uses the configured streak threshold, including a one-digit signal', () => {
    expect(nextParityStreak('DIGITEVEN', 2, 0, 1)).toBe(1);
    expect(nextParityStreak('DIGITODD', 3, 3, 5)).toBe(4);
    expect(nextParityStreak('DIGITODD', 7, 4, 5)).toBe(5);
    expect(nextParityStreak('DIGITODD', 2, 4, 5)).toBe(0);
});

test.each([
    ['DIGITEVEN', [2, 4, 0, 6, 1, 8]],
    ['DIGITODD', [1, 7, 3, 9, 0, 5]],
] as const)('triggers on the third matching digit for %s and resets on a mismatch', (contract, digits) => {
    let streak = 0;
    expect(digits.map(digit => (streak = nextParityStreak(contract, digit, streak)))).toEqual([1, 2, 3, 3, 0, 1]);
});
