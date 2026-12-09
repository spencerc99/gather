// ABOUTME: Searches the signed-in user's Are.na channels for collection search.
// ABOUTME: Returns nothing without an Are.na connection or an empty search.
import { useQuery } from "@tanstack/react-query";
import { useContext } from "react";
import { useDebounceValue } from "tamagui";
import { getUserChannels } from "../arena";
import { filterArenaChannelSuggestions } from "../arenaChannelSuggestions";
import { DatabaseContext } from "../db";
import { UserContext } from "../user";

export function useArenaChannelSuggestions(searchValue: string) {
  const { arenaAccessToken } = useContext(UserContext);
  const { getArenaCollectionIds } = useContext(DatabaseContext);
  const debouncedSearch = useDebounceValue(searchValue.trim(), 400);
  const enabled = Boolean(arenaAccessToken) && debouncedSearch.length > 0;

  const { data: importedArenaIds } = useQuery({
    queryKey: ["collections", "ids"],
    queryFn: async () => await getArenaCollectionIds(),
    enabled,
  });

  const { data, isFetching } = useQuery({
    queryKey: ["channels", "suggestions", { search: debouncedSearch }],
    queryFn: async () => {
      const resp = await getUserChannels(arenaAccessToken!, {
        search: debouncedSearch,
        per: 10,
      });
      return resp.channels;
    },
    enabled,
    staleTime: 60 * 1000,
    retry: false,
  });

  return {
    channels: enabled
      ? filterArenaChannelSuggestions(data, importedArenaIds)
      : [],
    isLoading: enabled && isFetching,
  };
}
