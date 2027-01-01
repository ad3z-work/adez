import { StepStakeLedger, validStepMultiplier } from '../step-flow-stakes';

const signal = { epoch: 100, quote: 12 };

it('keeps session records in purchase order beyond the visible history', () => {
    const ledger = new StepStakeLedger(1, 1, 2, 0.1);
    for (let i = 0; i < 110; i++) ledger.submitted(i, 'Rise', signal);
    for (let i = 109; i > 0; i--) ledger.settle(i, i < 104 ? 1 : -1);
    expect(ledger.records()).toEqual({ longestWins: 0, longestLosses: 0 });
    ledger.settle(0, 1);
    expect(ledger.records()).toEqual({ longestWins: 104, longestLosses: 6 });
});
const price = (offset: number, quote: number) => ({ epoch: signal.epoch + offset, quote });

it('rounds half cents and currency subunits once at each loss and resets exactly on a win', () => {
    const ledger = new StepStakeLedger(0.35, 2.1, 2, 0.1);
    for (const [index, stake] of [0.74, 1.55, 3.26, 6.85].entries()) {
        ledger.submitted(index, 'Rise', signal);
        ledger.settle(index, -1);
        expect(ledger.snapshot()).toMatchObject({ nextStake: stake, level: index + 1 });
    }
    ledger.submitted(7, 'Fall', signal);
    ledger.settle(7, 1);
    expect(ledger.snapshot()).toMatchObject({ nextStake: 0.35, level: 0, provisional: false });
    const micro = new StepStakeLedger(0.00000015, 2.1, 8, 0.1);
    micro.submitted(1, 'Fall', signal);
    micro.settle(1, -0.00000015);
    expect(micro.snapshot().nextStake).toBe(0.00000032);
});

it('invalidates a loss when a later entry time is reported, then uses the corrected exit without a settlement', () => {
    const ledger = new StepStakeLedger(1, 2.1, 2, 0.5);
    ledger.submitted(1, 'Rise', signal);
    ledger.observe(price(1, 12.5));
    ledger.observe(price(2, 12));
    expect(ledger.estimatedResult(1)).toBe('Lost');
    ledger.align(1, 102, 12);
    expect(ledger.snapshot().waitingForOutcome).toBe(true);
    ledger.observe(price(3, 12.5));
    expect(ledger.snapshot()).toMatchObject({ nextStake: 1, level: 0, provisional: true, waitingForOutcome: false });
    ledger.settle(1, 0.95);
    expect(ledger.snapshot().provisional).toBe(false);
});

it('never invents a loss from missed ticks, wrong step size or a broker entry mismatch', () => {
    for (const entry of [null, 12.4, 12.1]) {
        const ledger = new StepStakeLedger(1, 2.1, 2, 0.1);
        ledger.submitted(1, 'Rise', signal);
        if (entry != null) ledger.observe(price(1, entry));
        ledger.observe(price(2, 12));
        if (entry === 12.1) ledger.align(1, 101, 11.9);
        expect(ledger.snapshot()).toEqual({ nextStake: 1, level: 0, waitingForOutcome: true, provisional: false });
        ledger.settle(1, -1);
        expect(ledger.snapshot().nextStake).toBe(2.1);
    }
});

it('undoes a refunded or rejected estimate without erasing previous losses', () => {
    const ledger = new StepStakeLedger(1, 2.1, 2, 0.1);
    ledger.submitted(1, 'Rise', signal);
    ledger.settle(1, -1);
    ledger.submitted(2, 'Fall', signal);
    ledger.observe(price(1, 12.1));
    ledger.observe(price(2, 12));
    expect(ledger.snapshot()).toMatchObject({ level: 0, nextStake: 1, provisional: true });
    ledger.settle(2, 0);
    ledger.settle(2, -1);
    expect(ledger.snapshot()).toEqual({ nextStake: 2.1, level: 1, waitingForOutcome: false, provisional: false });
});

it('prevents nonrepresentable increases and rejects unsafe multiplier inputs', () => {
    for (const bad of [0, -1, 0.99, 2.111, NaN, Infinity, 1e15]) expect(validStepMultiplier(bad)).toBe(false);
    for (const valid of [1, 1.01, 2.1, 2.25]) expect(validStepMultiplier(valid)).toBe(true);
    const ledger = new StepStakeLedger(100, 1e13, 2, 0.1);
    ledger.submitted(1, 'Rise', signal);
    ledger.settle(1, -1);
    expect(ledger.snapshot().nextStake).toBeNull();
});

it('keeps progression across a long session after history is trimmed', () => {
    const ledger = new StepStakeLedger(1, 1.01, 2, 0.1);
    for (let i = 0; i < 150; i++) {
        ledger.submitted(i, 'Rise', signal);
        ledger.settle(i, -1);
    }
    expect(ledger.snapshot().level).toBe(150);
    ledger.submitted(200, 'Fall', signal);
    ledger.settle(200, 1);
    expect(ledger.snapshot()).toMatchObject({ level: 0, nextStake: 1 });
});
