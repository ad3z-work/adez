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
    AI: 2,
    DIGIT_ENTRY: 3,
    CONSECUTIVE: 4,
    HEDGING: 5,
    CHART: 6,
    TUTORIAL: 7,
});

export const MAX_STRATEGIES = 10;

export const TAB_IDS = [
    'id-dbot-dashboard', 'id-bot-builder', 'id-ai', 'id-digit-entry', 'id-consecutive', 'id-hedging', 'id-charts', 'id-tutorials',
];

export const DEBOUNCE_INTERVAL_TIME = 500;
