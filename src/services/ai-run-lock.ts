let active = false;

export const isAiRunActive = () => active;

export function acquireAiRun() {
    if (active) return null;
    active = true;
    return () => { active = false; };
}
