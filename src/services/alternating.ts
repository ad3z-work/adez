import type { ScannerSettings } from './consecutive-scanner';
import type { DigitContract } from './digit-entry-rules';

export function compareVolatility(a: string, b: string) {
    const level = (symbol: string) => Number(symbol.match(/^(?:1HZ|R_)([0-9]+)/)?.[1] ?? Infinity);
    return level(a) - level(b) || Number(a.startsWith('1HZ')) - Number(b.startsWith('1HZ')) || a.localeCompare(b);
}

// Draw only when switching. Reject the incomplete tail to keep every choice equally likely.
export function randomMarketIndex(size: number, current = -1) {
    const choices = current < 0 ? size : size - 1;
    if (choices < 1) throw new Error('No market available.');
    const limit = 2 ** 32 - (2 ** 32 % choices);
    const sample = new Uint32Array(1);
    do {
        crypto.getRandomValues(sample);
    } while (sample[0] >= limit);
    const index = sample[0] % choices;
    return current >= 0 && index >= current ? index + 1 : index;
}

export function directContract(settings: ScannerSettings, index: number): DigitContract {
    const parity: DigitContract[] = ['DIGITEVEN', 'DIGITODD'];
    const range: DigitContract[] = ['DIGITOVER', 'DIGITUNDER'];
    if (settings.allContracts) return [...parity, ...range][index % 4];
    if (settings.bothParities) return parity[index % 2];
    if (settings.bothBarriers) return range[index % 2];
    return settings.contract;
}
