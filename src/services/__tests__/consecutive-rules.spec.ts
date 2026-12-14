import { nextParityStreak } from '../digit-entry-rules';

test.each([
    ['DIGITEVEN', [2, 4, 0, 6, 1, 8]],
    ['DIGITODD', [1, 7, 3, 9, 0, 5]],
] as const)('triggers on the third matching digit for %s and resets on a mismatch', (contract, digits) => {
    let streak = 0;
    expect(digits.map(digit => (streak = nextParityStreak(contract, digit, streak)))).toEqual([1, 2, 3, 3, 0, 1]);
});
