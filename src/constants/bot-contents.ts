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
    FOREX: 2,
    AI: 3,
    DIGIT_ENTRY: 4,
    CONSECUTIVE: 5,
    ALTERNATING: 6,
    HEDGING: 7,
    RISE_FALL: 8,
    CHART: 9,
    TUTORIAL: 10,
});

export const MAX_STRATEGIES = 10;

export const TAB_IDS = [
    'id-dbot-dashboard', 'id-bot-builder', 'id-forex', 'id-ai', 'id-digit-entry', 'id-consecutive', 'id-alternating', 'id-hedging', 'id-rise-fall', 'id-charts', 'id-tutorials',
];

export const DEBOUNCE_INTERVAL_TIME = 500;
