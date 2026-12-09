// ABOUTME: Picks which of the user's Are.na channels to suggest in collection search.
// ABOUTME: Drops channels already imported as collections and caps the list length.
import type { ArenaChannelInfo } from "./arena";

export const ArenaChannelSuggestionLimit = 5;

export function filterArenaChannelSuggestions(
  channels: ArenaChannelInfo[] | undefined,
  importedArenaIds: Set<string> | undefined,
  limit: number = ArenaChannelSuggestionLimit,
): ArenaChannelInfo[] {
  if (!channels) {
    return [];
  }
  const seen = new Set<string>();
  const result: ArenaChannelInfo[] = [];
  for (const channel of channels) {
    if (channel == null || channel.id == null) {
      continue;
    }
    const id = channel.id.toString();
    if (seen.has(id) || importedArenaIds?.has(id)) {
      continue;
    }
    seen.add(id);
    result.push(channel);
    if (result.length >= limit) {
      break;
    }
  }
  return result;
}
