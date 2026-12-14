import type { DigitContract } from './digit-entry-rules';

export type TradeTick = { digit: number; quote: number; epoch?: number };
export type DigitEntryTrade = {
    key: string;
    sentAt: number;
    market: string;
    symbol: string;
    contract: DigitContract;
    stake: number;
    currency: string;
    trigger: TradeTick;
    previousDigit?: number;
    nextTick?: TradeTick;
    settlement?: TradeTick;
    contractId?: number;
    profit?: number;
    status: 'pending' | 'open' | 'settled' | 'rejected' | 'unconfirmed';
};

export function compareSettlement(next?: TradeTick, settled?: TradeTick): 'match' | 'different' | 'unverified' {
    if (next?.epoch == null || settled?.epoch == null) return 'unverified';
    return next.epoch === settled.epoch && next.quote === settled.quote ? 'match' : 'different';
}

export function removeLegacyDigitHistory() {
    try {
        for (let index = localStorage.length - 1; index >= 0; index -= 1) {
            const key = localStorage.key(index);
            if (key?.startsWith('dbot.digitEntry.history.')) localStorage.removeItem(key);
        }
    } catch {
        // Digit Entry history does not rely on browser storage.
    }
}
