import {
    advanceScanner,
    appendScannerDigit,
    getScannerSignals,
    type ScannerProgress,
    type ScannerSettings,
    scannerTickGap,
} from '../consecutive-scanner';

const all: ScannerSettings = { contract: 'DIGITEVEN', allContracts: true, streakLength: 3 };

test('keeps the last ten digits in chronological order without mutating a published snapshot', () => {
    const first = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    expect(appendScannerDigit(first, 0)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 0]);
    expect(first[0]).toBe(0);
    expect(getScannerSignals([], all)).toEqual([]);
});

test('each market uses its own expected tick interval', () => {
    expect(scannerTickGap('R_10', undefined, 200)).toBe(false);
    expect(scannerTickGap('R_10', 200, 202)).toBe(false);
    expect(scannerTickGap('1HZ10V', 200, 202)).toBe(true);
    expect(scannerTickGap('R_100', 200, 204)).toBe(true);
    expect(scannerTickGap('1HZ100V', 201, 202)).toBe(false);
});

test('the displayed signal is the watched condition, including when the order is the opposite contract', () => {
    expect(getScannerSignals([2, 4, 6], { contract: 'DIGITODD', reverseStreak: true })).toEqual([
        { signal: 'DIGITEVEN', contract: 'DIGITODD', count: 3 },
    ]);
    expect(getScannerSignals([5, 4, 3, 2], { contract: 'DIGITOVER' })).toEqual([
        { signal: 'DIGITOVER', contract: 'DIGITOVER', count: 0 },
    ]);
    expect(getScannerSignals([6, 8, 6, 5], { ...all, reverseStreak: true })).toEqual([
        { signal: 'DIGITODD', contract: 'DIGITEVEN', count: 1 },
        { signal: 'DIGITOVER', contract: 'DIGITUNDER', count: 3 },
    ]);
});

test('the live counters reflect a settlement reset without erasing the observed digits', () => {
    const settings = { ...all, reverseStreak: true };
    const progress = { primary: 0, secondary: 0 };
    expect(getScannerSignals([6, 8, 6], settings, progress).map(signal => signal.count)).toEqual([0, 0]);
    expect(advanceScanner(8, 6, progress, settings)).toEqual({ contracts: [], progress: { primary: 1, secondary: 1 } });
});

test.each<ScannerSettings>([
    { contract: 'DIGITEVEN' },
    { contract: 'DIGITODD' },
    { contract: 'DIGITOVER' },
    { contract: 'DIGITUNDER' },
    { contract: 'DIGITEVEN', bothParities: true },
    { contract: 'DIGITOVER', bothBarriers: true },
    all,
])('the preview and live engine agree on the streaks and orders for %o', mode => {
    for (const reverseStreak of [false, true]) {
        for (const streakLength of [1, 3, 10]) {
            const settings = { ...mode, reverseStreak, streakLength };
            let digits: number[] = [];
            let progress: ScannerProgress | undefined;
            for (const digit of [0, 2, 4, 4, 5, 7, 9, 8, 6, 4, 3, 1, 1, ...Array<number>(11).fill(6)]) {
                const result = advanceScanner(digit, digits[digits.length - 1], progress, settings);
                progress = result.progress;
                digits = appendScannerDigit(digits, digit);
                const preview = getScannerSignals(digits, settings);
                expect(getScannerSignals(digits, settings, progress)).toEqual(preview);
                expect(result.contracts).toEqual(preview.filter(s => s.count === streakLength).map(s => s.contract));
            }
        }
    }
});
