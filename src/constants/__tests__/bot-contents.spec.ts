import { DBOT_TABS, resolveTabHash, TAB_HASHES, TAB_IDS } from '../bot-contents';

describe('Step Rise/Fall tab navigation', () => {
    it.each(['#step_flow', '#ai', '#all', '#ALL'])('opens the replacement tab for %s', hash => {
        const index = TAB_HASHES.indexOf(resolveTabHash(hash));
        expect(index).toBe(DBOT_TABS.STEP_FLOW);
        expect(TAB_IDS[index]).toBe('id-step-flow');
        expect(TAB_HASHES[index]).toBe('step_flow');
    });

    it('preserves the other trading tabs and their numeric positions', () => {
        expect(DBOT_TABS.STEP_FLOW).toBe(4);
        expect(TAB_IDS).toHaveLength(TAB_HASHES.length);
        expect(TAB_HASHES.indexOf(resolveTabHash('#rise_fall'))).toBe(DBOT_TABS.RISE_FALL);
        expect(TAB_HASHES.indexOf(resolveTabHash('#hedging'))).toBe(DBOT_TABS.HEDGING);
        expect(resolveTabHash('')).toBe('');
    });
});
