export type MarketTick = { quote: number; epoch: number };
export const AI_DURATION = 5;
export const AI_HISTORY = 600;
export const AI_CONTRACTS = {
    CALL: 'Rise',
    PUT: 'Fall',
    DIGITOVER: 'Over 4',
    DIGITUNDER: 'Under 5',
    DIGITEVEN: 'Even',
    DIGITODD: 'Odd',
} as const;
export type AiContract = keyof typeof AI_CONTRACTS;

export function lowerConfidence(wins: number, count: number): number {
    if (!count) return 0;
    const p = wins / count;
    const z = 4;
    const adjustment = z * z / count;
    return (p + adjustment / 2 - z * Math.sqrt((p * (1 - p) + adjustment / 4) / count)) / (1 + adjustment);
}

export function recentPriceMovement(ticks: MarketTick[]): number {
    const recent = ticks.slice(-300);
    if (recent.length < 2) return Infinity;
    let squared = 0;
    for (let index = 1; index < recent.length; index += 1) {
        const previous = recent[index - 1].quote;
        const current = recent[index].quote;
        if (previous <= 0 || current <= 0) return Infinity;
        const change = Math.log(current / previous);
        squared += change ** 2;
    }
    return Math.sqrt(squared / (recent.length - 1));
}

export function analyseMarket(ticks: MarketTick[], precision: number, recovery: boolean) {
    if (ticks.length < AI_HISTORY) return [];
    const contracts: AiContract[] = recovery
        ? ['DIGITOVER', 'DIGITUNDER', 'DIGITEVEN', 'DIGITODD', 'CALL', 'PUT']
        : ['CALL', 'PUT'];
    const half = Math.floor(ticks.length / 2);
    const windows = [ticks.slice(0, half), ticks.slice(half)];

    return contracts.map(contract => {
        let sampleSize = 0;
        const conservativeRate = Math.min(...windows.map(window => {
            let wins = 0;
            let trials = 0;
            for (let i = 0; i + AI_DURATION < window.length; i += AI_DURATION) {
                const entry = window[i].quote;
                const exit = window[i + AI_DURATION].quote;
                const digit = Number(exit.toFixed(precision).slice(-1));
                const won = {
                    CALL: exit > entry,
                    PUT: exit < entry,
                    DIGITOVER: digit > 4,
                    DIGITUNDER: digit < 5,
                    DIGITEVEN: digit % 2 === 0,
                    DIGITODD: digit % 2 === 1,
                }[contract];
                if (won) wins += 1;
                trials += 1;
            }
            sampleSize += trials;
            return lowerConfidence(wins, trials);
        }));
        return { contract, conservativeRate, sampleSize };
    });
}

export function passesQuote(rate: number, ask: number, payout: number): boolean {
    return Number.isFinite(ask) && Number.isFinite(payout) &&
        ask > 0 && payout > ask && rate >= ask / payout + 0.03;
}
