import type { DigitEntrySettings } from './digit-entry.service';
import {
    consecutiveSignalContract,
    DEFAULT_PARITY_STREAK,
    type DigitContract,
    digitParityContract,
    matchesDigitContract,
    MAX_PARITY_STREAK,
    nextParityStreak,
} from './digit-entry-rules';

export type ScannerSettings = Pick<
    DigitEntrySettings,
    'skipStreak' | 'randomMarkets' | 'contract' | 'streakLength' | 'reverseStreak' | 'bothParities' | 'bothBarriers' | 'allContracts'
>;
export type ScannerProgress = { primary: number; secondary: number };
export type ScannerSignal = { signal: DigitContract; contract: DigitContract; count: number };

export function appendScannerDigit(digits: readonly number[], digit: number): number[] {
    return [...digits.slice(1 - MAX_PARITY_STREAK), digit];
}

export function scannerTickGap(symbol: string, previousEpoch: number | undefined, epoch: number): boolean {
    return previousEpoch !== undefined && epoch - previousEpoch > (symbol.startsWith('1HZ') ? 1 : 2);
}

function signalTypes(digit: number, settings: ScannerSettings): DigitContract[] {
    const range = digit >= 5 ? 'DIGITOVER' : 'DIGITUNDER';
    if (settings.allContracts) return [digitParityContract(digit), range];
    if (settings.bothParities) return [digitParityContract(digit)];
    if (settings.bothBarriers) return [range];
    return [consecutiveSignalContract(settings.contract, settings.reverseStreak)];
}

/** A live run may have reset on settlement even when the same digits are still visible. */
export function getScannerSignals(
    digits: readonly number[],
    settings: ScannerSettings,
    progress?: ScannerProgress
): ScannerSignal[] {
    if (!digits.length) return [];
    const target = settings.streakLength ?? DEFAULT_PARITY_STREAK;
    return signalTypes(digits[digits.length - 1], settings).map((signal, index) => {
        let count = 0;
        if (progress) {
            count = index === 0 ? progress.primary : progress.secondary;
        } else {
            for (let i = digits.length - 1; i >= 0 && count < target && matchesDigitContract(signal, digits[i]); i--) {
                count++;
            }
        }
        return { signal, contract: consecutiveSignalContract(signal, settings.reverseStreak), count };
    });
}

export function advanceScanner(
    digit: number,
    previousDigit: number | undefined,
    preceding: ScannerProgress | undefined,
    settings: ScannerSettings
) {
    const target = settings.streakLength ?? DEFAULT_PARITY_STREAK;
    const types = signalTypes(digit, settings);
    const advance = (signal: DigitContract, previous = 0) =>
        nextParityStreak(signal, digit, matchesDigitContract(signal, previousDigit) ? previous : 0, target);
    const primary = advance(types[0], preceding?.primary);
    const secondary = types[1] ? advance(types[1], preceding?.secondary) : 0;
    const contracts: DigitContract[] = [];
    if (primary === target) contracts.push(consecutiveSignalContract(types[0], settings.reverseStreak));
    if (secondary === target) contracts.push(consecutiveSignalContract(types[1], settings.reverseStreak));
    return { progress: { primary, secondary }, contracts };
}
