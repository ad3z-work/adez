type TTabsTitle = {
    [key: string]: string | number;
};

type TDashboardTabIndex = {
    [key: string]: number;
};

export const tabs_title: TTabsTitle = Object.freeze({
    WORKSPACE: 'Workspace',
    CHART: 'Chart',
});

export const DBOT_TABS: TDashboardTabIndex = Object.freeze({
    DASHBOARD: 0,
    BOT_BUILDER: 1,
    FOREX_5M: 2,
    FOREX: 3,
    STEP_FLOW: 4,
    DIGIT_ENTRY: 5,
    CONSECUTIVE: 6,
    ALTERNATING: 7,
    HEDGING: 8,
    RISE_FALL: 9,
    GOLD: 10,
    CHART: 11,
    TUTORIAL: 12,
});

export const MAX_STRATEGIES = 10;

export const TAB_IDS = [
    'id-dbot-dashboard', 'id-bot-builder', 'id-forex-5m', 'id-forex', 'id-step-flow', 'id-digit-entry', 'id-consecutive', 'id-alternating', 'id-hedging', 'id-rise-fall', 'id-gold', 'id-charts', 'id-tutorials',
];

export const TAB_HASHES = Object.keys(DBOT_TABS)
    .sort((a, b) => DBOT_TABS[a] - DBOT_TABS[b])
    .map(key => key.toLowerCase());

export function resolveTabHash(hash: string) {
    const key = hash.replace(/^#/, '').toLowerCase();
    return key === 'ai' || key === 'all' ? 'step_flow' : key;
}

export const DEBOUNCE_INTERVAL_TIME = 500;
