import type { Trade } from './history';

export function summarize(rows: Trade[], places: number) {
    const scale = 10 ** places;
    let gross = 0, losses = 0, stake = 0, openStake = 0, highest = 0, wins = 0, lost = 0, even = 0;
    let highLevel = -1, missing = 0, winRun = 0, lossRun = 0, mostWins = 0, mostLosses = 0;
    let peak = 0, drawdown = 0, best = 0, worst = 0;
    for (const row of [...rows].sort((a, b) => a.time - b.time)) {
        const paid = Math.round(row.stake * scale);
        stake += paid;
        highest = Math.max(highest, paid);
        if (row.level === undefined) missing++;
        else highLevel = Math.max(highLevel, row.level);
        if (row.profit === undefined) {
            openStake += paid;
            winRun = lossRun = 0;
            continue;
        }
        const result = Math.round(row.profit * scale);
        if (result > 0) { wins++; gross += result; }
        else if (result < 0) { lost++; losses -= result; }
        else even++;
        winRun = result > 0 ? winRun + 1 : 0;
        lossRun = result < 0 ? lossRun + 1 : 0;
        mostWins = Math.max(mostWins, winRun);
        mostLosses = Math.max(mostLosses, lossRun);
        best = Math.max(best, result);
        worst = Math.min(worst, result);
        peak = Math.max(peak, gross - losses);
        drawdown = Math.max(drawdown, peak - gross + losses);
    }
    const net = gross - losses;
    return {
        net: net / scale, gross: gross / scale, losses: losses / scale, highest: highest / scale,
        stake: stake / scale, openStake: openStake / scale, highLevel, missing, wins, lost, even,
        open: rows.length - wins - lost - even, mostWins, mostLosses, best: best / scale,
        worst: worst / scale, drawdown: drawdown / scale, payout: (stake - openStake + net) / scale,
        rate: wins + lost ? (100 * wins / (wins + lost)).toFixed(1) + '%' : '—',
        roi: stake > openStake ? (100 * net / (stake - openStake)).toFixed(1) + '%' : '—',
    };
}
