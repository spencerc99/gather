// ABOUTME: Verifies photo picker day grouping/labels and native-pick handling.
// ABOUTME: Covers day sections, layouts, day selection, dedupe and fallbacks.
import { describe, expect, it } from "@jest/globals";
import {
  buildDayGridItems,
  computeGridItemLayouts,
  formatAlreadyInGatherMessage,
  formatDayLabel,
  getDayKey,
  partitionNativePicks,
  resolveNativePicks,
  toggleDaySelection,
} from "./photoPicker";

// Local-time constructors so the tests hold in any timezone.
const at = (y: number, m: number, d: number, h = 12, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();
// Saturday, Nov 28 2026, 3pm.
const now = at(2026, 11, 28, 15);

describe("formatDayLabel", () => {
  it("labels today and yesterday by calendar day, not 24h windows", () => {
    expect(formatDayLabel(at(2026, 11, 28, 0, 5), now)).toBe("Today");
    expect(formatDayLabel(at(2026, 11, 27, 23, 59), now)).toBe("Yesterday");
    expect(formatDayLabel(at(2026, 11, 27, 0, 1), now)).toBe("Yesterday");
  });

  it("uses the weekday name within the last week", () => {
    expect(formatDayLabel(at(2026, 11, 26), now)).toBe("Thursday");
    expect(formatDayLabel(at(2026, 11, 22), now)).toBe("Sunday");
  });

  it("uses a short date beyond a week, adding the year when not current", () => {
    expect(formatDayLabel(at(2026, 11, 21), now)).toBe("Sat, Nov 21");
    expect(formatDayLabel(at(2025, 11, 22), now)).toBe("Sat, Nov 22, 2025");
  });

  it("does not call future-dated photos Today/weekday", () => {
    expect(formatDayLabel(at(2026, 11, 30), now)).toBe("Mon, Nov 30");
  });
});

describe("getDayKey", () => {
  it("is a zero-padded local date", () => {
    expect(getDayKey(at(2026, 3, 5, 23, 59))).toBe("2026-03-05");
  });
});

describe("buildDayGridItems", () => {
  const asset = (id: string, ts: number) => ({ id, creationTime: ts });

  it("emits a header per day followed by fixed-width rows", () => {
    const items = buildDayGridItems(
      [
        asset("a", at(2026, 11, 28, 14)),
        asset("b", at(2026, 11, 28, 10)),
        asset("c", at(2026, 11, 28, 9)),
        asset("d", at(2026, 11, 28, 8)),
        asset("e", at(2026, 11, 27, 20)),
      ],
      3,
      now,
    );
    expect(items.map((i) => i.type)).toEqual([
      "header",
      "row",
      "row",
      "header",
      "row",
    ]);
    expect(items[0]).toMatchObject({
      title: "Today",
      assetIds: ["a", "b", "c", "d"],
    });
    expect(items[1]).toMatchObject({
      assets: [{ id: "a" }, { id: "b" }, { id: "c" }],
    });
    expect(items[2]).toMatchObject({ assets: [{ id: "d" }] });
    expect(items[3]).toMatchObject({ title: "Yesterday", assetIds: ["e"] });
  });

  it("keeps keys unique when a day reappears out of order", () => {
    const items = buildDayGridItems(
      [
        asset("a", at(2026, 11, 28)),
        asset("b", at(2026, 11, 27)),
        asset("c", at(2026, 11, 28)),
      ],
      3,
      now,
    );
    const keys = items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(items.filter((i) => i.type === "header")).toHaveLength(3);
  });

  it("returns nothing for no assets", () => {
    expect(buildDayGridItems([], 3, now)).toEqual([]);
  });
});

describe("computeGridItemLayouts", () => {
  it("accumulates offsets across mixed header and row heights", () => {
    expect(
      computeGridItemLayouts(
        [
          { type: "header" },
          { type: "row" },
          { type: "row" },
          { type: "header" },
        ],
        40,
        100,
      ),
    ).toEqual([
      { length: 40, offset: 0 },
      { length: 100, offset: 40 },
      { length: 100, offset: 140 },
      { length: 40, offset: 240 },
    ]);
  });
});

describe("toggleDaySelection", () => {
  const selectable = (id: string) => id !== "added";

  it("appends the day's unselected, selectable photos after the current order", () => {
    expect(
      toggleDaySelection(["x", "b"], ["a", "added", "b", "c"], selectable),
    ).toEqual(["x", "b", "a", "c"]);
  });

  it("deselects the day when all selectable photos are already selected", () => {
    expect(
      toggleDaySelection(["a", "x", "c"], ["a", "added", "c"], selectable),
    ).toEqual(["x"]);
  });

  it("is a no-op when nothing in the day is selectable", () => {
    const prev = ["x"];
    expect(toggleDaySelection(prev, ["added"], selectable)).toBe(prev);
  });
});

describe("partitionNativePicks", () => {
  const pick = (assetId: string | null) => ({
    assetId,
    uri: `file:///${assetId}`,
  });

  it("splits picks into fresh vs already-in-Gather, preserving order", () => {
    const result = partitionNativePicks(
      [pick("a"), pick("b"), pick("c"), pick("d")],
      ["b", "d"],
      [],
    );
    expect(result.fresh.map((p) => p.assetId)).toEqual(["a", "c"]);
    expect(result.inGather.map((p) => p.assetId)).toEqual(["b", "d"]);
    expect(result.droppedDuplicates).toBe(0);
  });

  it("drops picks already staged and repeats within the pick", () => {
    const result = partitionNativePicks(
      [pick("a"), pick("b"), pick("a"), pick("c")],
      ["c"],
      ["b", null, undefined],
    );
    expect(result.fresh.map((p) => p.assetId)).toEqual(["a"]);
    expect(result.inGather.map((p) => p.assetId)).toEqual(["c"]);
    expect(result.droppedDuplicates).toBe(2);
  });

  it("always keeps picks without an assetId", () => {
    const result = partitionNativePicks([pick(null), pick(null)], [], []);
    expect(result.fresh).toHaveLength(2);
  });
});

describe("resolveNativePicks", () => {
  const library: Record<string, { id: string }> = {
    a: { id: "a" },
    c: { id: "c" },
  };
  const lookup = async (id: string) => {
    if (id === "boom") {
      throw new Error("MEDIA_LIBRARY permission is required");
    }
    return library[id] ?? null;
  };

  it("maps picks to library assets and falls back to the exported file", async () => {
    const picks = [
      { assetId: "a", uri: "file:///a" },
      { assetId: null, uri: "file:///none" },
      { assetId: "limited", uri: "file:///limited" },
      { assetId: "boom", uri: "file:///boom" },
      { assetId: "c", uri: "file:///c" },
    ];
    const result = await resolveNativePicks(picks, lookup);
    expect(result.libraryAssets).toEqual([{ id: "a" }, { id: "c" }]);
    expect(result.filePicks.map((p) => p.uri)).toEqual([
      "file:///none",
      "file:///limited",
      "file:///boom",
    ]);
  });
});

describe("formatAlreadyInGatherMessage", () => {
  it("phrases partial and full overlaps", () => {
    expect(formatAlreadyInGatherMessage(2, 5)).toBe(
      "2 of these are already in Gather",
    );
    expect(formatAlreadyInGatherMessage(3, 3)).toBe(
      "All 3 of these are already in Gather",
    );
    expect(formatAlreadyInGatherMessage(1, 1)).toBe(
      "This photo is already in Gather",
    );
  });
});
