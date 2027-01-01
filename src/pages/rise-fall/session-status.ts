import { readHistory } from './history';

export function rememberSession(key: string, market: string, reason?: string) {
    if (!key) return;
    try {
        const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const text = reason ? 'Stopped · ' + reason :
            'Session interrupted before a stop was recorded. Check Deriv for open trades before restarting.';
        sessionStorage.setItem(key + '/status', market + ' · ' + stamp + ' UTC · ' + text);
    } catch {
        // Private browsing can disable storage. Keep the live status available.
    }
}

export function lastSession(key: string) {
    if (!key) return '';
    try {
        return sessionStorage.getItem(key + '/status') || '';
    } catch {
        return '';
    }
}

export function hasPendingOrder(key: string) {
    return readHistory(key).rows.some(trade => trade.profit === undefined);
}
