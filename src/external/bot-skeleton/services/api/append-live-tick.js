export function appendLiveTick(history, tick) {
    const previous = history.at(-1);
    if (previous && previous.epoch > tick.epoch) return history;
    return [...history.slice(1), { ...tick, sequence: (previous?.sequence ?? 0) + 1 }];
}
