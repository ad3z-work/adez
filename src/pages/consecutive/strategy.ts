import type { ScannerSettings } from '@/services/consecutive-scanner';
import { DIGIT_ENTRY_CONTRACTS, type DigitContract } from '@/services/digit-entry-rules';

export const choices = {
    ...DIGIT_ENTRY_CONTRACTS,
    both: 'Both (Even and Odd)',
    bothBarriers: 'Both (Over 4 and Under 5)',
    all: 'All four (Even, Odd, Over 4, Under 5)',
};

export type Choice = keyof typeof choices;

export function choiceFor(settings?: ScannerSettings): Choice {
    if (settings?.allContracts) return 'all';
    if (settings?.bothParities) return 'both';
    if (settings?.bothBarriers) return 'bothBarriers';
    return settings?.contract ?? 'DIGITEVEN';
}

export function strategyFor(choice: Choice, streakLength: number, reverseStreak: boolean): ScannerSettings {
    const contract: DigitContract =
        choice === 'all' || choice === 'both' ? 'DIGITEVEN' : choice === 'bothBarriers' ? 'DIGITOVER' : choice;
    return {
        contract,
        streakLength,
        reverseStreak,
        bothParities: choice === 'both',
        bothBarriers: choice === 'bothBarriers',
        allContracts: choice === 'all',
    };
}
