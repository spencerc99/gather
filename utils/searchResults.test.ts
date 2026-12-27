// ABOUTME: Verifies the text, highlights, and recent searches shown on the search screen.
// ABOUTME: Covers long text, missing titles, quote styles, and duplicate searches.
import { describe, expect, it } from "@jest/globals";
import { BlockType } from "./mimeTypes";
import {
  addRecentSearch,
  getBlockResultText,
  getSnippet,
  splitByMatches,
} from "./searchResults";

describe("splitByMatches", () => {
  it("marks every match without changing the text", () => {
    expect(splitByMatches("Moss on moss", ["moss"])).toEqual([
      { text: "Moss", isMatch: true },
      { text: " on ", isMatch: false },
      { text: "moss", isMatch: true },
    ]);
  });

  it("treats regex characters literally and matches either quote style", () => {
    expect(splitByMatches("a.b (c)", ["(c)"])).toContainEqual({
      text: "(c)",
      isMatch: true,
    });
    expect(splitByMatches("it's", ["it’s"])).toEqual([
      { text: "it's", isMatch: true },
    ]);
  });
});

describe("getSnippet", () => {
  it("moves to the first match in long text", () => {
    const snippet = getSnippet(`${"word ".repeat(100)}needle after`, ["needle"]);
    expect(snippet.startsWith("…word ")).toBe(true);
    expect(snippet).toContain("needle after");
  });
});

describe("getBlockResultText", () => {
  it("uses the text itself when a note has no title", () => {
    expect(
      getBlockResultText({ type: BlockType.Text, content: "hello\nthere" }, []),
    ).toEqual({ title: "hello there" });
  });

  it("shows the detail that matched", () => {
    expect(
      getBlockResultText(
        {
          type: BlockType.Link,
          content: "",
          title: "Site",
          description: "About",
          source: "https://are.na",
        },
        ["are.na"],
      ),
    ).toEqual({ title: "Site", snippet: "https://are.na" });
  });

  it("shows the place when that is what matched", () => {
    expect(
      getBlockResultText(
        {
          type: BlockType.Image,
          content: "a.jpg",
          description: "At dusk",
          locationData: {
            latitude: 35,
            longitude: 135,
            name: "Kyoto",
            city: "Kyoto",
            country: "Japan",
          },
        },
        ["kyoto"],
      ),
    ).toEqual({ title: "Image", snippet: "Kyoto, Japan" });
  });

  it("names the type of untitled media", () => {
    expect(
      getBlockResultText({ type: BlockType.Image, content: "a.jpg" }, []),
    ).toEqual({ title: "Image", snippet: undefined });
  });
});

describe("addRecentSearch", () => {
  it("moves a repeated search to the front and keeps eight", () => {
    expect(addRecentSearch(["a", "Moss"], " moss ")).toEqual(["moss", "a"]);
    expect(addRecentSearch([..."abcdefgh"], "i")).toHaveLength(8);
  });
});
