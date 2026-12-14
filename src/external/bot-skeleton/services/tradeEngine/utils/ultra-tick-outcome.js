const digitRules = new Map([
    ['DIGITEVEN', digit => digit % 2 === 0],
    ['DIGITODD', digit => digit % 2 === 1],
    ['DIGITMATCH', (digit, barrier) => digit === barrier],
    ['DIGITDIFF', (digit, barrier) => digit !== barrier],
    ['DIGITOVER', (digit, barrier) => digit > barrier],
    ['DIGITUNDER', (digit, barrier) => digit < barrier],
]);

/** Returns undefined when the available ticks cannot establish a local result. */
export function getUltraTickOutcome({ contractType, startTime, duration, durationUnit, barrier, pipSize }, ticks) {
    if (durationUnit !== 't' || !Number.isSafeInteger(duration) || duration < 1 || !Number.isFinite(startTime)) {
        return undefined;
    }

    const isPriceContract = contractType === 'CALL' || contractType === 'PUT';
    const digitRule = digitRules.get(contractType);
    if (!isPriceContract && !digitRule) return undefined;
    if (isPriceContract && barrier != null && barrier !== '') return undefined;

    // Price contracts count duration ticks after the entry quote.
    const requiredTicks = duration + Number(isPriceContract);
    let entry;
    let exit;
    let lastEpoch = startTime;
    let lastSequence;
    let count = 0;
    for (const { epoch, quote, sequence } of ticks) {
        if (epoch <= startTime) continue;
        if (!Number.isFinite(epoch) || epoch < lastEpoch || !Number.isFinite(quote)) return undefined;
        if (epoch === lastEpoch && (!Number.isSafeInteger(sequence) || sequence <= lastSequence || lastSequence === undefined)) {
            return undefined;
        }
        if (lastSequence !== undefined && sequence !== lastSequence + 1) return undefined;
        lastSequence = sequence;
        lastEpoch = epoch;
        entry ??= quote;
        count += 1;
        if (count === requiredTicks) {
            exit = quote;
            break;
        }
    }
    if (exit === undefined) return undefined;

    if (isPriceContract) return (contractType === 'CALL' ? exit > entry : exit < entry) ? 'win' : 'loss';
    if (!Number.isInteger(pipSize) || pipSize < 0 || pipSize > 20 || Math.abs(exit) >= 1e21) return undefined;

    const digit = Number(exit.toFixed(pipSize).at(-1));
    if (contractType === 'DIGITEVEN' || contractType === 'DIGITODD') {
        return digitRule(digit) ? 'win' : 'loss';
    }
    if (!/^[0-9]$/.test(String(barrier))) return undefined;
    return digitRule(digit, Number(barrier)) ? 'win' : 'loss';
}
