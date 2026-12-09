// ABOUTME: Verifies which Are.na channels are suggested in collection search.
// ABOUTME: Covers dropping already-imported channels, dedupe, and the cap.
import { describe, expect, it } from "@jest/globals";
import { filterArenaChannelSuggestions } from "./arenaChannelSuggestions";
import type { ArenaChannelInfo } from "./arena";

const channel = (id: number) => ({ id, title: `c${id}` }) as ArenaChannelInfo;

describe("filterArenaChannelSuggestions", () => {
  it("returns empty for no channels", () => {
    expect(filterArenaChannelSuggestions(undefined, new Set())).toEqual([]);
  });

  it("drops channels already imported", () => {
    const result = filterArenaChannelSuggestions(
      [channel(1), channel(2), channel(3)],
      new Set(["2"]),
    );
    expect(result.map((c) => c.id)).toEqual([1, 3]);
  });

  it("dedupes and caps to the limit", () => {
    const result = filterArenaChannelSuggestions(
      [channel(1), channel(1), channel(2), channel(3)],
      undefined,
      2,
    );
    expect(result.map((c) => c.id)).toEqual([1, 2]);
  });
});
