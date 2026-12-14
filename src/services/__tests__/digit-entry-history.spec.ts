import { compareSettlement, removeLegacyDigitHistory } from '../digit-entry-history';

test('requires the same time and price before confirming next-tick settlement', () => {
    const next = { digit: 4, quote: 123.44, epoch: 101 };
    expect(compareSettlement(next, { ...next })).toBe('match');
    expect(compareSettlement(next, { ...next, quote: 123.54 })).toBe('different');
    expect(compareSettlement(next, { ...next, epoch: 102 })).toBe('different');
    expect(compareSettlement(next, { ...next, epoch: undefined })).toBe('unverified');
});

test('removes histories saved by older builds while preserving other preferences', () => {
    localStorage.setItem('dbot.digitEntry.history.account-1', '[{}]');
    localStorage.setItem('dbot.digitEntry.history.account-2', '[{}]');
    localStorage.setItem('dbot.digitEntry.preference', 'even');

    removeLegacyDigitHistory();

    expect(localStorage.getItem('dbot.digitEntry.history.account-1')).toBeNull();
    expect(localStorage.getItem('dbot.digitEntry.history.account-2')).toBeNull();
    expect(localStorage.getItem('dbot.digitEntry.preference')).toBe('even');
    localStorage.removeItem('dbot.digitEntry.preference');
});
