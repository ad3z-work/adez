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
    return orders.get(account)?.values().next().value;
}

/** @param {string} account @param {object} [owner] */
export function reserveRotationOrder(account, owner = undefined) {
    const accountOrders = orders.get(account);
    if (accountOrders && (!owner || getRotationOrder(account).owner !== owner)) return null;
    const order = { contractId: undefined, owner };
    if (accountOrders) accountOrders.add(order);
    else orders.set(account, new Set([order]));
    return order;
}

export function releaseRotationOrder(account, order) {
    const accountOrders = orders.get(account);
    if (accountOrders?.delete(order) && !accountOrders.size) orders.delete(account);
}
