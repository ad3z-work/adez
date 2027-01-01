import { lastSession, rememberSession } from '../session-status';

test('a reload leaves an interruption notice scoped to the account until a stop is recorded', () => {
    rememberSession('test-session', 'Gold');
    expect(lastSession('test-session')).toContain('Session interrupted');
    expect(lastSession('other-session')).toBe('');
    rememberSession('test-session', 'Gold', 'Take profit reached.');
    expect(lastSession('test-session')).toContain('Stopped · Take profit reached.');
    expect(lastSession('test-session')).not.toContain('interrupted');
    sessionStorage.removeItem('test-session/status');
});
