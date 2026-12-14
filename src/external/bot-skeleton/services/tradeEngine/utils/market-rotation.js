const storageKey = 'dbot.marketRotation';
export const OPEN_MARKET_ROTATION = 'dbot:open-market-rotation';
const orders = new Map();

export function readMarketRotation() {
    try {
        const symbols = JSON.parse(localStorage.getItem(storageKey) || '[]');
        return Array.isArray(symbols) ? [...new Set(symbols.filter(isMarketSymbol))] : [];
    } catch {
        return [];
    }
}

export function saveMarketRotation(symbols) {
    localStorage.setItem(storageKey, JSON.stringify(symbols));
}

function isMarketSymbol(symbol) {
    return typeof symbol === 'string' && /^\w{2,30}$/.test(symbol);
}

export function nextRotationIndex(index, size, hasSettledTrade) {
    return index < 0 ? 0 : hasSettledTrade ? (index + 1) % size : index;
}

export function getRotationOrder(account) {
    return orders.get(account);
}

export function reserveRotationOrder(account) {
    if (orders.has(account)) return null;
    const order = { contractId: undefined };
    orders.set(account, order);
    return order;
}

export function releaseRotationOrder(account, order) {
    if (orders.get(account) === order) orders.delete(account);
}
