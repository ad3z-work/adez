import {
    getRotationOrder,
    nextRotationIndex,
    readMarketRotation,
    releaseRotationOrder,
    reserveRotationOrder,
    saveMarketRotation,
} from '../market-rotation';

afterEach(() => localStorage.removeItem('dbot.marketRotation'));

test('overlapping orders stay isolated to their owning session until all are released', () => {
    const account = 'overlap-account';
    const owner = {};
    const first = reserveRotationOrder(account, owner);
    const second = reserveRotationOrder(account, owner);
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    expect(reserveRotationOrder(account, {})).toBeNull();
    releaseRotationOrder(account, first);
    expect(getRotationOrder(account)).toBe(second);
    expect(reserveRotationOrder(account)).toBeNull();
    releaseRotationOrder(account, second);
    expect(getRotationOrder(account)).toBeUndefined();
});

test('restores exact symbols in selection order and removes invalid or repeated entries', () => {
    saveMarketRotation(['R_50', '1HZ100V', 'R_50', '<invalid>']);
    expect(readMarketRotation()).toEqual(['R_50', '1HZ100V']);
    saveMarketRotation([]);
    expect(readMarketRotation()).toEqual([]);
});

test('starts on the first market and advances only after settlement', () => {
    expect(nextRotationIndex(-1, 3, false)).toBe(0);
    expect(nextRotationIndex(0, 3, false)).toBe(0);
    expect(nextRotationIndex(0, 3, true)).toBe(1);
    expect(nextRotationIndex(2, 3, true)).toBe(0);
});

test('an unresolved order blocks another reservation until its own reservation is released', () => {
    const order = reserveRotationOrder('test-account');
    expect(order).toBeTruthy();
    expect(reserveRotationOrder('test-account')).toBeNull();
    releaseRotationOrder('test-account', { contractId: 42 });
    expect(getRotationOrder('test-account')).toBe(order);
    releaseRotationOrder('test-account', order);
    expect(getRotationOrder('test-account')).toBeUndefined();
});
