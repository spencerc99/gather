// ABOUTME: Verifies cold-start tab restoration after the app process was reclaimed.
// ABOUTME: Covers the restore window, unknown tabs, and malformed stored records.
import { describe, expect, it } from "@jest/globals";
import {
  LastTabRestoreWindowMs,
  createLastTabRecord,
  getInitialTabPath,
} from "./lastTab";

const now = 1_700_000_000_000;

describe("getInitialTabPath", () => {
  it("restores a recently used tab", () => {
    expect(getInitialTabPath({ tab: "review", at: now - 60_000 }, now)).toBe(
      "/review",
    );
  });

  it("opens home once the restore window has passed", () => {
    expect(
      getInitialTabPath(
        { tab: "review", at: now - LastTabRestoreWindowMs - 1 },
        now,
      ),
    ).toBe("/home");
  });

  it("opens home for missing, malformed, or unknown records", () => {
    expect(getInitialTabPath(null, now)).toBe("/home");
    expect(getInitialTabPath("review", now)).toBe("/home");
    expect(getInitialTabPath({ tab: "settings", at: now }, now)).toBe("/home");
    expect(getInitialTabPath({ tab: "review" }, now)).toBe("/home");
    expect(getInitialTabPath({ tab: "review", at: now + 60_000 }, now)).toBe(
      "/home",
    );
  });
});

describe("createLastTabRecord", () => {
  it("records only primary tabs", () => {
    expect(createLastTabRecord("organize", now)).toEqual({
      tab: "organize",
      at: now,
    });
    expect(createLastTabRecord("modal", now)).toBeNull();
  });
});
