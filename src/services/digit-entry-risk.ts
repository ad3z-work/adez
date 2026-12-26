export type PendingRisk = { stake: number; payout?: number; won?: boolean; settled?: boolean };

/** Live outcomes remain estimates until the broker settles the actual contract. */
export function digitEntryRisk(
    confirmedProfit: number,
    outcomes: Iterable<PendingRisk>,
    reservedStakes: Iterable<number>,
    precision: number
) {
    const scale = 10 ** precision;
    const units = (amount: number) => Math.round(amount * scale);
    let live = units(confirmedProfit);
    let reserved = 0;
    let unpricedOrders = 0;
    for (const stake of reservedStakes) reserved += Math.ceil(stake * scale - 1e-8);
    for (const outcome of outcomes) {
        if (outcome.settled) continue;
        if (outcome.won === false) live -= units(outcome.stake);
        else if (outcome.won === true && outcome.payout !== undefined) {
            live += units(outcome.payout) - units(outcome.stake);
        } else unpricedOrders++;
    }
    return {
        liveProfit: live / scale,
        riskFloor: (units(confirmedProfit) - reserved) / scale,
        unpricedOrders,
    };
}
