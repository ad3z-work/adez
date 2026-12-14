import { getUltraTickOutcome } from '../ultra-tick-outcome';

const base = { startTime: 100, duration: 1, durationUnit: 't', pipSize: 2 };

test.each([
    ['DIGITEVEN', undefined, 'win'],
    ['DIGITODD', undefined, 'loss'],
    ['DIGITMATCH', '0', 'win'],
    ['DIGITDIFF', '0', 'loss'],
    ['DIGITOVER', '0', 'loss'],
    ['DIGITUNDER', '1', 'win'],
])('applies the %s rule to the final displayed digit', (contractType, barrier, expected) => {
    expect(getUltraTickOutcome({ ...base, contractType, barrier }, [{ epoch: 101, quote: 12.1 }])).toBe(expected);
});

test('uses a separate entry and exit tick for Rise/Fall', () => {
    const ticks = [{ epoch: 101, quote: 12 }, { epoch: 102, quote: 13 }];
    expect(getUltraTickOutcome({ ...base, contractType: 'CALL' }, ticks)).toBe('win');
    expect(getUltraTickOutcome({ ...base, contractType: 'PUT' }, ticks)).toBe('loss');
    expect(getUltraTickOutcome({ ...base, contractType: 'CALL' }, ticks.slice(0, 1))).toBeUndefined();
});

test('defers ambiguous ticks and unsupported contracts to Deriv', () => {
    const ticks = [{ epoch: 101, quote: 12 }, { epoch: 101, quote: 13 }];
    expect(getUltraTickOutcome({ ...base, contractType: 'CALL' }, ticks)).toBeUndefined();
    expect(getUltraTickOutcome({ ...base, contractType: 'ACCU' }, ticks)).toBeUndefined();
    expect(getUltraTickOutcome({ ...base, contractType: 'DIGITMATCH' }, ticks)).toBeUndefined();
});

test('counts distinct live arrivals with the same timestamp and rejects gaps', () => {
    const contract = { ...base, contractType: 'CALL' };
    const ticks = [
        { epoch: 101, quote: 12, sequence: 7 },
        { epoch: 101, quote: 13, sequence: 8 },
    ];
    expect(getUltraTickOutcome(contract, ticks)).toBe('win');
    expect(getUltraTickOutcome(contract, [ticks[0], { ...ticks[1], sequence: 9 }])).toBeUndefined();
});
