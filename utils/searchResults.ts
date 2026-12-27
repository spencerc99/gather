// ABOUTME: Chooses the text shown for each search result and marks matching words.
// ABOUTME: Keeps the list of recent searches short and free of duplicates.
import { Block } from "./dataTypes";
import { BlockType } from "./mimeTypes";

export const RecentSearchesKey = "recentSearches";
const MaxRecentSearches = 8;
const SnippetLength = 140;
const SnippetLead = 40;

export const BlockTypeLabels: Record<BlockType, string> = {
  [BlockType.Text]: "Text",
  [BlockType.Image]: "Image",
  [BlockType.Link]: "Link",
  [BlockType.Video]: "Video",
  [BlockType.Audio]: "Audio",
  [BlockType.Document]: "File",
};

function getTermsRegex(terms: string[]): RegExp | null {
  if (terms.length === 0) return null;
  const alternatives = [...terms]
    .sort((a, b) => b.length - a.length)
    .map((term) =>
      term
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/['‘’"“”]/g, "['‘’\"“”]"),
    );
  return new RegExp(`(${alternatives.join("|")})`, "gi");
}

export function splitByMatches(
  text: string,
  terms: string[],
): { text: string; isMatch: boolean }[] {
  const regex = getTermsRegex(terms);
  if (!regex) return [{ text, isMatch: false }];
  // Splitting on a capture group puts the matches at the odd indexes.
  return text
    .split(regex)
    .map((part, index) => ({ text: part, isMatch: index % 2 === 1 }))
    .filter((part) => part.text.length > 0);
}

export function getSnippet(text: string, terms: string[]): string {
  const flattened = text.replace(/\s+/g, " ").trim();
  const firstMatch = getTermsRegex(terms)?.exec(flattened)?.index ?? 0;
  // Start on a whole word, or at the match itself when no space comes before it.
  const wordStart = flattened.indexOf(" ", firstMatch - SnippetLead) + 1;
  const start =
    firstMatch > SnippetLead
      ? wordStart > 0
        ? Math.min(wordStart, firstMatch)
        : firstMatch
      : 0;
  const end = start + SnippetLength;
  return `${start > 0 ? "…" : ""}${flattened.slice(start, end).trim()}${
    end < flattened.length ? "…" : ""
  }`;
}

export function getBlockResultText(
  block: Pick<
    Block,
    "type" | "title" | "description" | "content" | "source" | "locationData"
  >,
  terms: string[],
): { title: string; snippet?: string } {
  const { type, content } = block;
  const title = block.title?.trim();
  const description = block.description?.trim();
  const source = block.source?.trim();
  const { name, street, city, region, country } = block.locationData ?? {};
  // The name is often the street address again, so drop repeats.
  const place = [...new Set([name, street, city, region, country])]
    .filter(Boolean)
    .join(", ");

  if (type === BlockType.Text) {
    const text = getSnippet(content, terms);
    return title ? { title, snippet: text } : { title: text };
  }

  const matches = (value: string) => getTermsRegex(terms)?.test(value);
  const details = [description, source, place].filter(
    (value): value is string => Boolean(value),
  );
  const detail = details.find(matches) ?? details[0];
  return {
    title: title || BlockTypeLabels[type],
    snippet: detail ? getSnippet(detail, terms) : undefined,
  };
}

export function addRecentSearch(recents: string[], search: string): string[] {
  const trimmed = search.trim();
  if (!trimmed) return recents;
  return [
    trimmed,
    ...recents.filter(
      (recent) => recent.toLowerCase() !== trimmed.toLowerCase(),
    ),
  ].slice(0, MaxRecentSearches);
}
