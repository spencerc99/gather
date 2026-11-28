// ABOUTME: Decides which primary tab Gather reopens on a cold start after iOS ends the process.
// ABOUTME: Restores the last tab only when the app was left recently; otherwise opens home.

export const LastTabKey = "lastTab";
export const RestorableTabs = ["home", "organize", "review", "profile"] as const;
export type RestorableTab = (typeof RestorableTabs)[number];

// Mirrors iOS state-restoration expectations: if the system reclaimed the app
// shortly after it was backgrounded, put the person back where they were. After
// a longer absence, open the capture screen as usual.
export const LastTabRestoreWindowMs = 30 * 60 * 1000;

export interface LastTabRecord {
  tab: RestorableTab;
  at: number;
}

export function isRestorableTab(value: unknown): value is RestorableTab {
  return (
    typeof value === "string" &&
    (RestorableTabs as readonly string[]).includes(value)
  );
}

export function createLastTabRecord(
  tab: string,
  now: number,
): LastTabRecord | null {
  return isRestorableTab(tab) ? { tab, at: now } : null;
}

export function getInitialTabPath(
  record: unknown,
  now: number,
): `/${RestorableTab}` {
  if (!record || typeof record !== "object") {
    return "/home";
  }
  const { tab, at } = record as Partial<LastTabRecord>;
  if (
    !isRestorableTab(tab) ||
    typeof at !== "number" ||
    now - at < 0 ||
    now - at > LastTabRestoreWindowMs
  ) {
    return "/home";
  }
  return `/${tab}`;
}
