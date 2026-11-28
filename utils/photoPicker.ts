// ABOUTME: Pure helpers for the photo picker: day grouping/labels for the grid
// ABOUTME: and dedupe/mapping of native (PHPicker) picks into the staged shape.

const DayMs = 24 * 60 * 60 * 1000;
const WeekdayNames = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const ShortWeekdayNames = WeekdayNames.map((d) => d.slice(0, 3));
const ShortMonthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function startOfLocalDay(ts: number): Date {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

// Stable local-calendar-day key, e.g. "2026-11-28".
export function getDayKey(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// Whole calendar days between two timestamps in local time (DST-safe).
function calendarDaysBetween(earlier: number, later: number): number {
  return Math.round(
    (startOfLocalDay(later).getTime() - startOfLocalDay(earlier).getTime()) /
      DayMs,
  );
}

// "Today", "Yesterday", a weekday name within the last week, otherwise
// "Sat, Nov 22" (plus ", 2025" when not in the current year).
export function formatDayLabel(ts: number, now: number = Date.now()): string {
  const diff = calendarDaysBetween(ts, now);
  const d = new Date(ts);
  if (diff === 0) {
    return "Today";
  }
  if (diff === 1) {
    return "Yesterday";
  }
  if (diff > 1 && diff < 7) {
    return WeekdayNames[d.getDay()];
  }
  const base = `${ShortWeekdayNames[d.getDay()]}, ${
    ShortMonthNames[d.getMonth()]
  } ${d.getDate()}`;
  return d.getFullYear() === new Date(now).getFullYear()
    ? base
    : `${base}, ${d.getFullYear()}`;
}

export interface DatedAsset {
  id: string;
  creationTime: number;
}

export type PhotoGridItem<T extends DatedAsset> =
  | {
      type: "header";
      key: string;
      dayKey: string;
      title: string;
      // Every asset id in this day (in display order), for "select day".
      assetIds: string[];
    }
  | { type: "row"; key: string; dayKey: string; assets: T[] };

// Flattens assets (already in display order) into day header items followed
// by fixed-width rows, so a plain FlatList can render a sectioned 3-col grid
// with predictable item heights. Same-day assets are expected to be contiguous
// (the library is sorted by creation time); a day that reappears later simply
// starts a new section rather than reordering the list.
export function buildDayGridItems<T extends DatedAsset>(
  assets: T[],
  numColumns: number,
  now: number = Date.now(),
): PhotoGridItem<T>[] {
  const items: PhotoGridItem<T>[] = [];
  let i = 0;
  let sectionIndex = 0;
  while (i < assets.length) {
    const dayKey = getDayKey(assets[i].creationTime);
    const start = i;
    while (i < assets.length && getDayKey(assets[i].creationTime) === dayKey) {
      i++;
    }
    const dayAssets = assets.slice(start, i);
    // sectionIndex keeps keys unique if a day appears in two runs.
    const sectionKey = `${dayKey}#${sectionIndex++}`;
    items.push({
      type: "header",
      key: `h:${sectionKey}`,
      dayKey,
      title: formatDayLabel(assets[start].creationTime, now),
      assetIds: dayAssets.map((a) => a.id),
    });
    for (let r = 0; r < dayAssets.length; r += numColumns) {
      items.push({
        type: "row",
        key: `r:${sectionKey}:${r / numColumns}`,
        dayKey,
        assets: dayAssets.slice(r, r + numColumns),
      });
    }
  }
  return items;
}

// Precomputes offsets for getItemLayout over mixed header/row items.
export function computeGridItemLayouts(
  items: { type: "header" | "row" }[],
  headerHeight: number,
  rowHeight: number,
): { length: number; offset: number }[] {
  let offset = 0;
  return items.map((item) => {
    const length = item.type === "header" ? headerHeight : rowHeight;
    const layout = { length, offset };
    offset += length;
    return layout;
  });
}

// Toggles a whole day's selectable assets: if every selectable one is already
// selected, they are all removed; otherwise the missing ones are appended in
// display order (keeping existing selection order intact).
export function toggleDaySelection(
  selectedIds: string[],
  dayAssetIds: string[],
  isSelectable: (id: string) => boolean,
): string[] {
  const selectable = dayAssetIds.filter(isSelectable);
  if (!selectable.length) {
    return selectedIds;
  }
  const selectedSet = new Set(selectedIds);
  const allSelected = selectable.every((id) => selectedSet.has(id));
  if (allSelected) {
    const remove = new Set(selectable);
    return selectedIds.filter((id) => !remove.has(id));
  }
  return [...selectedIds, ...selectable.filter((id) => !selectedSet.has(id))];
}

// Minimal slice of expo-image-picker's ImagePickerAsset these helpers need.
export interface NativePick {
  assetId?: string | null;
  uri: string;
}

export interface PartitionedPicks<P extends NativePick> {
  // Picks not already in Gather or staged (includes picks with no assetId,
  // which can't be checked).
  fresh: P[];
  // Picks whose assetId is already saved in Gather.
  inGather: P[];
  // Picks dropped because they're already staged / selected, or duplicated
  // within the same pick.
  droppedDuplicates: number;
}

// Splits native picks into new vs already-in-Gather, silently dropping any
// that are already staged in the composer (or selected in the grid) and any
// repeats within the pick itself. Order is preserved.
export function partitionNativePicks<P extends NativePick>(
  picks: P[],
  existingInGather: Iterable<string>,
  stagedAssetIds: Iterable<string | null | undefined>,
): PartitionedPicks<P> {
  const existing = new Set(existingInGather);
  const seen = new Set<string>();
  for (const id of stagedAssetIds) {
    if (id) {
      seen.add(id);
    }
  }
  const fresh: P[] = [];
  const inGather: P[] = [];
  let droppedDuplicates = 0;
  for (const pick of picks) {
    const id = pick.assetId;
    if (!id) {
      fresh.push(pick);
      continue;
    }
    if (seen.has(id)) {
      droppedDuplicates++;
      continue;
    }
    seen.add(id);
    (existing.has(id) ? inGather : fresh).push(pick);
  }
  return { fresh, inGather, droppedDuplicates };
}

export interface ResolvedPicks<A, P extends NativePick> {
  // Picks resolved to a media-library asset: these go through the exact same
  // path as grid selections (local_asset_id, EXIF capture time, location).
  libraryAssets: A[];
  // Picks with no assetId, or whose asset can't be read (limited / no library
  // permission): fall back to the file the picker exported.
  filePicks: P[];
}

// Maps native picks to media-library assets via `lookup` (getAssetInfoAsync),
// falling back to the picker's own file when there is no assetId or the
// lookup returns nothing / throws.
export async function resolveNativePicks<A, P extends NativePick>(
  picks: P[],
  lookup: (assetId: string) => Promise<A | null | undefined>,
): Promise<ResolvedPicks<A, P>> {
  const resolved = await Promise.all(
    picks.map(async (pick) => {
      if (!pick.assetId) {
        return null;
      }
      try {
        return (await lookup(pick.assetId)) ?? null;
      } catch {
        return null;
      }
    }),
  );
  const libraryAssets: A[] = [];
  const filePicks: P[] = [];
  resolved.forEach((asset, i) => {
    if (asset) {
      libraryAssets.push(asset);
    } else {
      filePicks.push(picks[i]);
    }
  });
  return { libraryAssets, filePicks };
}

export function formatAlreadyInGatherMessage(count: number, total: number) {
  if (count === total) {
    return count === 1
      ? "This photo is already in Gather"
      : `All ${count} of these are already in Gather`;
  }
  return `${count} of these are already in Gather`;
}
