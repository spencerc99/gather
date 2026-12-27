// ABOUTME: Queries local blocks and collections for the search screen, one page at a time.
// ABOUTME: Keeps the last results on screen while the next search loads.
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useCallback, useContext, useMemo } from "react";
import {
  BlockSelectLimit,
  CollectionSelectLimit,
  DatabaseContext,
} from "../db";
import { BlockType } from "../mimeTypes";

function usePagedSearch<T>({
  queryKey,
  fetchPage,
  pageSize,
  enabled,
}: {
  queryKey: readonly unknown[];
  fetchPage: (page: number) => Promise<T[]>;
  pageSize: number;
  enabled: boolean;
}) {
  const {
    data,
    error,
    isPending,
    isPlaceholderData,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    refetch,
  } = useInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam }) => await fetchPage(pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage, _pages, lastPageParam) =>
      lastPage.length < pageSize ? undefined : lastPageParam + 1,
    placeholderData: keepPreviousData,
    enabled,
  });

  const items = useMemo(() => (enabled ? (data?.pages.flat() ?? []) : []), [
    data,
    enabled,
  ]);

  const fetchMore = useCallback(() => {
    if (enabled && hasNextPage && !isFetchingNextPage && !isPlaceholderData) {
      void fetchNextPage();
    }
  }, [enabled, hasNextPage, isFetchingNextPage, isPlaceholderData, fetchNextPage]);

  return {
    items,
    error: enabled ? error : null,
    // An empty previous result says nothing about the search still running.
    isLoading:
      enabled && (isPending || (isPlaceholderData && items.length === 0)),
    isFetchingNextPage,
    fetchMore,
    refetch,
  };
}

export function useBlockSearch({
  search,
  blockType,
  enabled,
}: {
  search: string;
  blockType?: BlockType;
  enabled: boolean;
}) {
  const { getBlocks } = useContext(DatabaseContext);
  return usePagedSearch({
    queryKey: ["blocks", { search, blockType }],
    fetchPage: (page) => getBlocks({ page, search, blockType }),
    pageSize: BlockSelectLimit,
    enabled,
  });
}

export function useCollectionSearch({
  search,
  enabled,
}: {
  search: string;
  enabled: boolean;
}) {
  const { getCollections } = useContext(DatabaseContext);
  return usePagedSearch({
    queryKey: ["collections", { search, isPagedSearch: true }],
    fetchPage: (page) => getCollections({ page, search }),
    pageSize: CollectionSelectLimit,
    enabled,
  });
}

export function useCollectionTitles(): Map<string, string> | undefined {
  const { db } = useContext(DatabaseContext);
  const { data } = useQuery({
    queryKey: ["collections", "titles"],
    queryFn: async () => {
      const rows = await db.getAllAsync<{ id: number; title: string }>(
        `SELECT id, title FROM collections;`,
      );
      return new Map(rows.map(({ id, title }) => [id.toString(), title]));
    },
  });
  return data;
}
