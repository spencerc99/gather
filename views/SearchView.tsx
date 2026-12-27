// ABOUTME: Searches local collections and blocks, with type filters and recent searches.
// ABOUTME: Lets people find anything they saved without leaving Gather.
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { FlatList, Pressable } from "react-native";
import { ScrollView, Spinner, XStack, YStack, useDebounceValue } from "tamagui";
import { BlockSearchResult } from "../components/BlockSearchResult";
import { CollectionSummary } from "../components/CollectionSummary";
import {
  Icon,
  SearchBarInput,
  StyledButton,
  StyledText,
} from "../components/Themed";
import { getSearchTerms } from "../utils/blockSearch";
import { Block, Collection } from "../utils/dataTypes";
import {
  useBlockSearch,
  useCollectionSearch,
  useCollectionTitles,
} from "../utils/hooks/useSearch";
import { BlockType } from "../utils/mimeTypes";
import { useStickyValue } from "../utils/mmkv";
import { RecentSearchesKey, addRecentSearch } from "../utils/searchResults";

const CollectionPreviewCount = 3;
const CollectionsFilter = "collections";

type SearchFilter = BlockType | typeof CollectionsFilter;

const Filters: { value?: SearchFilter; label: string }[] = [
  { label: "All" },
  { value: CollectionsFilter, label: "Collections" },
  { value: BlockType.Text, label: "Text" },
  { value: BlockType.Image, label: "Images" },
  { value: BlockType.Link, label: "Links" },
  { value: BlockType.Video, label: "Videos" },
  { value: BlockType.Audio, label: "Audio" },
  { value: BlockType.Document, label: "Files" },
];

type SearchRow =
  | { kind: "heading"; id: string; label: string; onShowAll?: () => void }
  | { kind: "collection"; id: string; collection: Collection }
  | { kind: "block"; id: string; block: Block };

export function SearchView() {
  const router = useRouter();
  const [searchValue, setSearchValue] = useState("");
  const [filter, setFilter] = useState<SearchFilter | undefined>();
  const [recentSearches, setRecentSearches] = useStickyValue<string[]>(
    RecentSearchesKey,
    [],
  );
  // The search bar is uncontrolled, so filling it in means mounting it again.
  const [filledInCount, setFilledInCount] = useState(0);

  const debouncedValue = useDebounceValue(searchValue, 200);
  // Clearing the bar takes effect right away.
  const search = searchValue.trim() ? debouncedValue.trim() : "";
  const terms = useMemo(() => getSearchTerms(search), [search]);
  const hasSearch = searchValue.trim().length > 0;
  const isIdle = !hasSearch && !filter;

  const searchesBlocks = filter !== CollectionsFilter;
  const blockType = searchesBlocks ? filter : undefined;
  // Between the first keystroke and the debounce there is nothing to look up yet.
  const isReady = search.length > 0 || (!hasSearch && Boolean(filter));

  const blockResults = useBlockSearch({
    search,
    blockType,
    enabled: isReady && searchesBlocks,
  });
  const collectionResults = useCollectionSearch({
    search,
    enabled: isReady && (!filter || filter === CollectionsFilter),
  });
  const collectionTitles = useCollectionTitles();

  // Results can be edited or deleted from the screens opened on top of this one.
  const hasFocusedBefore = useRef(false);
  const refetchRef = useRef(() => {});
  refetchRef.current = () => {
    if (!isReady) return;
    if (searchesBlocks) void blockResults.refetch();
    if (!searchesBlocks || !filter) void collectionResults.refetch();
  };
  useFocusEffect(
    useCallback(() => {
      if (hasFocusedBefore.current) refetchRef.current();
      hasFocusedBefore.current = true;
    }, []),
  );

  const rows = useMemo<SearchRow[]>(() => {
    const toCollectionRow = (collection: Collection): SearchRow => ({
      kind: "collection",
      id: `collection-${collection.id}`,
      collection,
    });
    if (!searchesBlocks) return collectionResults.items.map(toCollectionRow);

    const blockRows = blockResults.items.map<SearchRow>((block) => ({
      kind: "block",
      id: `block-${block.id}`,
      block,
    }));
    if (filter || collectionResults.items.length === 0) return blockRows;

    return [
      {
        kind: "heading",
        id: "heading-collections",
        label: "Collections",
        onShowAll:
          collectionResults.items.length > CollectionPreviewCount
            ? () => setFilter(CollectionsFilter)
            : undefined,
      },
      ...collectionResults.items
        .slice(0, CollectionPreviewCount)
        .map(toCollectionRow),
      ...(blockRows.length > 0
        ? [
            { kind: "heading", id: "heading-blocks", label: "Items" } as const,
            ...blockRows,
          ]
        : []),
    ];
  }, [searchesBlocks, filter, blockResults.items, collectionResults.items]);

  const active = searchesBlocks ? blockResults : collectionResults;
  const error = blockResults.error ?? collectionResults.error;
  const isLoading =
    !isReady || blockResults.isLoading || collectionResults.isLoading;

  const saveSearch = useCallback(() => {
    if (searchValue.trim()) {
      setRecentSearches(addRecentSearch(recentSearches, searchValue));
    }
  }, [searchValue, recentSearches, setRecentSearches]);

  const openBlock = useCallback(
    (id: string) => {
      saveSearch();
      router.push({ pathname: "/block/[id]/", params: { id } });
    },
    [saveSearch, router],
  );

  const openCollection = useCallback(
    (id: string) => {
      saveSearch();
      // Collections open in the home tab, which is already underneath this screen.
      router.dismissTo({
        pathname: "/(tabs)/home",
        params: { collectionId: id, openedAt: Date.now().toString() },
      });
    },
    [saveSearch, router],
  );

  function renderRow({ item }: { item: SearchRow }) {
    switch (item.kind) {
      case "heading":
        return (
          <XStack
            justifyContent="space-between"
            alignItems="center"
            paddingHorizontal="$3"
            paddingTop="$3"
            paddingBottom="$1"
          >
            <StyledText bold>{item.label}</StyledText>
            {item.onShowAll && (
              <StyledText link onPress={item.onShowAll}>
                Show all
              </StyledText>
            )}
          </XStack>
        );
      case "collection":
        return (
          <Pressable
            accessibilityRole="button"
            onPress={() => openCollection(item.collection.id)}
          >
            <CollectionSummary
              collection={item.collection}
              viewProps={{ paddingVertical: "$2.5" }}
            />
          </Pressable>
        );
      case "block":
        return (
          <BlockSearchResult
            block={item.block}
            terms={terms}
            collectionTitles={collectionTitles}
            onPress={openBlock}
          />
        );
    }
  }

  function renderBody() {
    if (isIdle) {
      return (
        <ScrollView
          flex={1}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {recentSearches.length > 0 ? (
            <YStack paddingHorizontal="$3" paddingTop="$2">
              <XStack justifyContent="space-between" paddingBottom="$1">
                <StyledText bold>Recent</StyledText>
                <StyledText link onPress={() => setRecentSearches([])}>
                  Clear
                </StyledText>
              </XStack>
              {recentSearches.map((recent) => (
                <Pressable
                  key={recent}
                  accessibilityRole="button"
                  accessibilityLabel={`Search for ${recent}`}
                  onPress={() => {
                    setSearchValue(recent);
                    setFilledInCount((count) => count + 1);
                  }}
                >
                  <XStack gap="$2" alignItems="center" paddingVertical="$2.5">
                    <Icon name="time-outline" color="$gray9" />
                    <StyledText flex={1} numberOfLines={1}>
                      {recent}
                    </StyledText>
                  </XStack>
                </Pressable>
              ))}
            </YStack>
          ) : (
            <StyledText
              metadata
              textAlign="center"
              paddingTop="$8"
              paddingHorizontal="$6"
            >
              Search your collections, notes, links, and media by words, place,
              or website.
            </StyledText>
          )}
        </ScrollView>
      );
    }

    if (error) {
      return (
        <YStack flex={1} alignItems="center" paddingTop="$8" gap="$3">
          <StyledText metadata>Search didn't work.</StyledText>
          <StyledButton size="$small" onPress={() => refetchRef.current()}>
            Try again
          </StyledButton>
        </YStack>
      );
    }

    if (rows.length === 0) {
      return (
        <YStack
          flex={1}
          alignItems="center"
          paddingTop="$8"
          paddingHorizontal="$4"
          gap="$3"
        >
          {isLoading ? (
            <Spinner color="$orange9" size="large" />
          ) : (
            <>
              <StyledText metadata textAlign="center">
                {hasSearch
                  ? `Nothing found for “${search}”${filter ? " with this filter" : ""}.`
                  : "Nothing here yet."}
              </StyledText>
              {hasSearch && filter && (
                <StyledButton
                  size="$small"
                  onPress={() => setFilter(undefined)}
                >
                  Search everything
                </StyledButton>
              )}
            </>
          )}
        </YStack>
      );
    }

    return (
      <FlatList
        // A new search or filter starts back at the top.
        key={`${filter ?? "all"}-${search}`}
        data={rows}
        keyExtractor={(row) => row.id}
        renderItem={renderRow}
        // Keep fewer offscreen image results mounted (default is 21 screens).
        windowSize={7}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: 40 }}
        onEndReached={active.fetchMore}
        onEndReachedThreshold={1}
        ListFooterComponent={
          active.isFetchingNextPage ? (
            <YStack paddingVertical="$3" alignItems="center">
              <Spinner color="$orange9" />
            </YStack>
          ) : null
        }
      />
    );
  }

  return (
    <YStack flex={1} backgroundColor="$background">
      <YStack paddingHorizontal="$3" paddingTop="$3" paddingBottom="$2">
        <SearchBarInput
          key={filledInCount}
          searchValue={searchValue}
          setSearchValue={setSearchValue}
          autoFocus={filledInCount === 0}
          autoCorrect={false}
          onSubmitEditing={saveSearch}
          placeholder="Search everything..."
        />
      </YStack>
      <ScrollView
        horizontal
        flexGrow={0}
        flexShrink={0}
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 12,
          paddingBottom: 8,
          gap: 8,
        }}
      >
        {Filters.map(({ value, label }) => {
          const isSelected = filter === value;
          return (
            <StyledButton
              key={label}
              size="$small"
              borderRadius={100}
              theme={isSelected ? "blue" : "gray"}
              backgroundColor={isSelected ? "$blue6" : "$gray4"}
              accessibilityState={{ selected: isSelected }}
              onPress={() => setFilter(value)}
            >
              {label}
            </StyledButton>
          );
        })}
      </ScrollView>
      {renderBody()}
    </YStack>
  );
}
