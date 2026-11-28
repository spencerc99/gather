import { Image as ExpoImage } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import * as MediaLibrary from "expo-media-library";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  Dimensions,
  FlatList,
  Linking,
  Modal,
  Platform,
  Pressable,
  StatusBar,
} from "react-native";
import { Spinner, XStack, YStack } from "tamagui";
import { DatabaseContext } from "../utils/db";
import { ErrorsContext } from "../utils/errors";
import {
  PhotoGridItem,
  buildDayGridItems,
  computeGridItemLayouts,
  formatAlreadyInGatherMessage,
  partitionNativePicks,
  resolveNativePicks,
  toggleDaySelection,
} from "../utils/photoPicker";
import { Icon, IconType, StyledButton, StyledText, StyledView } from "./Themed";

const PageSize = 90;
const NumColumns = 3;
const CellGap = 2;
const DayHeaderHeight = 44;

type FilterMode = "all" | "new" | "added";
type ExistingPickChoice = "skip" | "add" | "cancel";

// Asks what to do with natively-picked photos that are already in Gather.
// "Skip them" is the preferred (bold) default.
function askAboutExistingPicks(
  count: number,
  total: number,
): Promise<ExistingPickChoice> {
  return new Promise((resolve) => {
    Alert.alert(
      formatAlreadyInGatherMessage(count, total),
      undefined,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve("cancel") },
        { text: "Add anyway", onPress: () => resolve("add") },
        {
          text: "Skip them",
          isPreferred: true,
          onPress: () => resolve("skip"),
        },
      ],
      { cancelable: true, onDismiss: () => resolve("cancel") },
    );
  });
}

interface CustomPhotoPickerProps {
  visible: boolean;
  onClose: () => void;
  // `assets` are media-library assets (from the grid, or native picks resolved
  // via their assetId). `filePicks` are native picks that couldn't be resolved
  // to a library asset (no assetId / limited or no library permission) and
  // only carry the file the system picker exported.
  onConfirm: (
    assets: MediaLibrary.Asset[],
    filePicks?: ImagePicker.ImagePickerAsset[],
  ) => void;
  // Asset ids already staged in the composer this session. Treated the same as
  // assets already saved to Gather: shown as "added" and not selectable.
  alreadyPickedAssetIds?: (string | null | undefined)[];
  // Bottom safe-area inset captured by the parent (useSafeAreaInsets() reports
  // 0 inside a native Modal) so the grid clears the home indicator.
  bottomInset?: number;
}

export function CustomPhotoPicker({
  visible,
  onClose,
  onConfirm,
  alreadyPickedAssetIds = [],
  bottomInset = 0,
}: CustomPhotoPickerProps) {
  const { getExistingAssetIds } = useContext(DatabaseContext);
  const { logError } = useContext(ErrorsContext);

  const [permission, requestPermission] = MediaLibrary.usePermissions();

  const [assets, setAssets] = useState<MediaLibrary.Asset[]>([]);
  const [endCursor, setEndCursor] = useState<string | undefined>(undefined);
  const [hasNextPage, setHasNextPage] = useState(true);
  const [isLoading, setIsLoading] = useState(false);

  // Asset ids that already exist in Gather (queried per page as photos load).
  const [existingAssetIds, setExistingAssetIds] = useState<Set<string>>(
    new Set(),
  );
  const [filter, setFilter] = useState<FilterMode>("all");
  // Ordered list of selected asset ids (mirrors the native picker's ordered
  // selection so the badge numbers match insertion order).
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const sessionAddedSet = useMemo(
    () => new Set(alreadyPickedAssetIds.filter((id): id is string => !!id)),
    [alreadyPickedAssetIds],
  );

  const isAdded = useCallback(
    (assetId: string) =>
      existingAssetIds.has(assetId) || sessionAddedSet.has(assetId),
    [existingAssetIds, sessionAddedSet],
  );

  const screenWidth = Dimensions.get("window").width;
  const cellSize = Math.floor(
    (screenWidth - CellGap * (NumColumns - 1)) / NumColumns,
  );

  const resetState = useCallback(() => {
    setAssets([]);
    setEndCursor(undefined);
    setHasNextPage(true);
    setExistingAssetIds(new Set());
    setSelectedIds([]);
    setFilter("all");
  }, []);

  // Track loading synchronously so rapid onEndReached calls don't double-fetch.
  const loadingRef = useRef(false);

  const loadPage = useCallback(
    async (cursor: string | undefined) => {
      if (loadingRef.current) {
        return;
      }
      // Never touch the media library before we actually have permission —
      // otherwise getAssetsAsync throws "MEDIA_LIBRARY permission is required".
      const perm = await MediaLibrary.getPermissionsAsync();
      if (!perm.granted) {
        return;
      }
      loadingRef.current = true;
      setIsLoading(true);
      try {
        const result = await MediaLibrary.getAssetsAsync({
          first: PageSize,
          after: cursor,
          mediaType: [
            MediaLibrary.MediaType.photo,
            MediaLibrary.MediaType.video,
          ],
          sortBy: [MediaLibrary.SortBy.creationTime],
        });

        setAssets((prev) => {
          // De-dupe in case of overlapping pages.
          const seen = new Set(prev.map((a) => a.id));
          const next = result.assets.filter((a) => !seen.has(a.id));
          return [...prev, ...next];
        });
        setEndCursor(result.endCursor);
        setHasNextPage(result.hasNextPage);

        // Cross-reference this page against Gather's saved blocks.
        const existing = await getExistingAssetIds(
          result.assets.map((a) => a.id),
        );
        if (existing.length) {
          setExistingAssetIds((prev) => {
            const next = new Set(prev);
            existing.forEach((id) => next.add(id));
            return next;
          });
        }
      } catch (err) {
        // Swallow so we never surface an unhandled rejection; stop paging.
        logError(err);
        setHasNextPage(false);
      } finally {
        loadingRef.current = false;
        setIsLoading(false);
      }
    },
    [getExistingAssetIds, logError],
  );

  // Request permission and load the first page when opened.
  useEffect(() => {
    if (!visible) {
      return;
    }
    let cancelled = false;
    (async () => {
      let granted = permission?.granted;
      if (!granted) {
        const resp = await requestPermission();
        granted = resp.granted;
      }
      if (!cancelled && granted && assets.length === 0) {
        void loadPage(undefined);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, permission?.granted]);

  const handleEndReached = useCallback(() => {
    if (!hasNextPage || loadingRef.current) {
      return;
    }
    void loadPage(endCursor);
  }, [hasNextPage, endCursor, loadPage]);

  const toggleSelect = useCallback(
    (assetId: string) => {
      if (isAdded(assetId)) {
        return;
      }
      setSelectedIds((prev) =>
        prev.includes(assetId)
          ? prev.filter((id) => id !== assetId)
          : [...prev, assetId],
      );
    },
    [isAdded],
  );

  const filteredAssets = useMemo(() => {
    switch (filter) {
      case "new":
        return assets.filter((a) => !isAdded(a.id));
      case "added":
        return assets.filter((a) => isAdded(a.id));
      default:
        return assets;
    }
  }, [assets, filter, isAdded]);

  const gridItems = useMemo(
    () => buildDayGridItems(filteredAssets, NumColumns),
    [filteredAssets],
  );
  const rowHeight = cellSize + CellGap;
  const itemLayouts = useMemo(
    () => computeGridItemLayouts(gridItems, DayHeaderHeight, rowHeight),
    [gridItems, rowHeight],
  );

  const isSelectable = useCallback(
    (assetId: string) => !isAdded(assetId),
    [isAdded],
  );
  const toggleDay = useCallback(
    (dayAssetIds: string[]) => {
      setSelectedIds((prev) =>
        toggleDaySelection(prev, dayAssetIds, isSelectable),
      );
    },
    [isSelectable],
  );

  const getSelectedGridAssets = useCallback(() => {
    const byId = new Map(assets.map((a) => [a.id, a]));
    return selectedIds
      .map((id) => byId.get(id))
      .filter((a): a is MediaLibrary.Asset => !!a);
  }, [assets, selectedIds]);

  const handleConfirm = useCallback(() => {
    onConfirm(getSelectedGridAssets());
    resetState();
  }, [getSelectedGridAssets, onConfirm, resetState]);

  // Native system picker (PHPicker): has iOS Photos search built in. Picks are
  // deduped against what's staged, checked against Gather, then resolved to
  // media-library assets so they take the same path as grid selections.
  const [isImporting, setIsImporting] = useState(false);
  const handleSearchPhotos = useCallback(async () => {
    if (isImporting) {
      return;
    }
    setIsImporting(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images", "videos"],
        allowsMultipleSelection: true,
        orderedSelection: true,
        selectionLimit: 0,
        // Keep the original (e.g. HEIC) file instead of transcoding, matching
        // what the grid path copies from the asset's localUri.
        preferredAssetRepresentationMode:
          ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
        quality: 1,
        // Only used for the file fallback (capture time / GPS from EXIF).
        exif: true,
      });
      if (result.canceled || !result.assets?.length) {
        return;
      }

      const existing = await getExistingAssetIds(
        result.assets.map((a) => a.assetId),
      );
      const { fresh, inGather } = partitionNativePicks(
        result.assets,
        existing,
        [...alreadyPickedAssetIds, ...selectedIds],
      );

      let toAdd = fresh;
      if (inGather.length) {
        const choice = await askAboutExistingPicks(
          inGather.length,
          fresh.length + inGather.length,
        );
        if (choice === "cancel") {
          return;
        }
        if (choice === "add") {
          // Preserve the user's pick order across fresh + existing.
          const keep = new Set([...fresh, ...inGather]);
          toAdd = result.assets.filter((a) => keep.has(a));
        }
      }
      if (!toAdd.length) {
        return;
      }

      const { libraryAssets, filePicks } = await resolveNativePicks(
        toAdd,
        // Metadata only here; the composer's own getAssetInfoAsync call does
        // the (possibly iCloud) download, exactly as for grid selections.
        (assetId) =>
          MediaLibrary.getAssetInfoAsync(assetId, {
            shouldDownloadFromNetwork: false,
          }),
      );
      onConfirm([...getSelectedGridAssets(), ...libraryAssets], filePicks);
      resetState();
    } catch (err) {
      logError(err);
    } finally {
      setIsImporting(false);
    }
  }, [
    isImporting,
    getExistingAssetIds,
    alreadyPickedAssetIds,
    selectedIds,
    getSelectedGridAssets,
    onConfirm,
    resetState,
    logError,
  ]);

  const handleClose = useCallback(() => {
    resetState();
    onClose();
  }, [resetState, onClose]);

  const permissionDenied =
    permission && !permission.granted && !permission.canAskAgain;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      // pageSheet presents the picker as a card the OS already insets below the
      // notch/Dynamic Island, so there's nothing for the header to clip under.
      // On Android presentationStyle is ignored, so pad for the status bar.
      presentationStyle="pageSheet"
      onRequestClose={handleClose}
    >
      <YStack
        flex={1}
        backgroundColor="$background"
        paddingTop={
          Platform.OS === "android" ? (StatusBar.currentHeight ?? 0) : 0
        }
      >
        <YStack flex={1}>
          {/* No top bar — swipe the sheet down to dismiss. Filters sit up top
              with extra padding so they clear the sheet's grab handle. */}
          <XStack
            gap="$2"
            paddingHorizontal="$3"
            paddingTop="$5"
            paddingBottom="$2.5"
            alignItems="center"
          >
            {(
              [
                ["all", "All"],
                ["new", "Not added"],
                ["added", "Added"],
              ] as [FilterMode, string][]
            ).map(([mode, label]) => (
              <Pressable key={mode} onPress={() => setFilter(mode)}>
                <StyledView
                  paddingHorizontal="$3"
                  paddingVertical="$1.5"
                  borderRadius={16}
                  backgroundColor={filter === mode ? "$orange9" : "$gray4"}
                >
                  <StyledText
                    fontSize="$3"
                    color={filter === mode ? "white" : "$color"}
                  >
                    {label}
                  </StyledText>
                </StyledView>
              </Pressable>
            ))}
            <StyledView flex={1} />
            {/* Opens the system photo picker, which has Photos search built in
                (people, places, things, text). */}
            <Pressable
              onPress={handleSearchPhotos}
              disabled={isImporting}
              accessibilityRole="button"
              accessibilityLabel="Search Photos"
            >
              <XStack
                paddingHorizontal="$3"
                paddingVertical="$1.5"
                borderRadius={16}
                backgroundColor="$gray4"
                alignItems="center"
                gap="$1.5"
              >
                {isImporting ? (
                  <StyledView
                    width={14}
                    height={14}
                    alignItems="center"
                    justifyContent="center"
                  >
                    <Spinner size="small" color="$orange9" scale={0.7} />
                  </StyledView>
                ) : (
                  <Icon name="search" type={IconType.Ionicons} size={14} />
                )}
                <StyledText fontSize="$3">Search</StyledText>
              </XStack>
            </Pressable>
          </XStack>

          {permissionDenied ? (
            <YStack
              flex={1}
              alignItems="center"
              justifyContent="center"
              gap="$3"
              paddingHorizontal="$4"
            >
              <StyledText textAlign="center">
                Gather needs access to your photos to add them.
              </StyledText>
              <StyledButton
                theme="orange"
                onPress={() => Linking.openSettings()}
              >
                Open Settings
              </StyledButton>
            </YStack>
          ) : (
            <FlatList<PhotoGridItem<MediaLibrary.Asset>>
              data={gridItems}
              keyExtractor={(item) => item.key}
              style={{ flex: 1 }}
              onEndReached={handleEndReached}
              onEndReachedThreshold={1.5}
              // removeClippedSubviews drops the views of offscreen cells, and on
              // iOS that intermittently leaves blank cells when they scroll back
              // into view. Keep it on Android (stable + helps memory) but rely on
              // expo-image's recycling on iOS instead.
              removeClippedSubviews={Platform.OS === "android"}
              // Items are rows of NumColumns cells (plus day headers), so these
              // counts are rows, not individual photos.
              initialNumToRender={10}
              windowSize={5}
              contentContainerStyle={{
                paddingBottom: 24,
              }}
              ListEmptyComponent={
                isLoading ? null : (
                  <YStack padding="$6" alignItems="center">
                    <StyledText metadata>
                      {filter === "added"
                        ? "Nothing here has been added yet."
                        : filter === "new"
                          ? "Everything here is already added."
                          : "No photos found."}
                    </StyledText>
                  </YStack>
                )
              }
              ListFooterComponent={
                isLoading ? (
                  <YStack padding="$4" alignItems="center">
                    <Spinner size="small" color="$orange9" />
                  </YStack>
                ) : null
              }
              maxToRenderPerBatch={6}
              getItemLayout={(_, index) => {
                // Each list item is either a day header or a full row of
                // NumColumns cells, both fixed-height, so offsets are
                // precomputed (computeGridItemLayouts) from the item sequence.
                const layout = itemLayouts[index] ?? {
                  length: rowHeight,
                  offset: 0,
                };
                return { ...layout, index };
              }}
              renderItem={({ item }) => {
                if (item.type === "header") {
                  const selectable = item.assetIds.filter(isSelectable);
                  const allSelected =
                    selectable.length > 0 &&
                    selectable.every((id) => selectedIds.includes(id));
                  return (
                    <DayHeader
                      title={item.title}
                      assetIds={item.assetIds}
                      canSelect={selectable.length > 0}
                      allSelected={allSelected}
                      onToggleDay={toggleDay}
                    />
                  );
                }
                return (
                  <XStack height={rowHeight}>
                    {item.assets.map((asset) => {
                      const selectionIndex = selectedIds.indexOf(asset.id);
                      return (
                        <PhotoCell
                          key={asset.id}
                          uri={asset.uri}
                          isVideo={
                            asset.mediaType === MediaLibrary.MediaType.video
                          }
                          duration={asset.duration}
                          added={isAdded(asset.id)}
                          isSelected={selectionIndex !== -1}
                          selectionIndex={selectionIndex}
                          cellSize={cellSize}
                          assetId={asset.id}
                          onPress={toggleSelect}
                        />
                      );
                    })}
                  </XStack>
                );
              }}
            />
          )}

          {/* Full-width Add button pinned to the bottom */}
          {!permissionDenied && (
            <YStack
              paddingHorizontal="$3"
              paddingTop="$2.5"
              paddingBottom={bottomInset + 12}
              borderTopWidth={1}
              borderTopColor="$gray4"
              backgroundColor="$background"
            >
              <StyledButton
                theme="green"
                size="$5"
                height={54}
                borderRadius={14}
                fontSize="$5"
                fontWeight="700"
                disabled={selectedIds.length === 0 || isImporting}
                opacity={selectedIds.length === 0 || isImporting ? 0.5 : 1}
                onPress={handleConfirm}
              >
                {selectedIds.length > 0
                  ? `Add ${selectedIds.length} photo${
                      selectedIds.length > 1 ? "s" : ""
                    }`
                  : "Select photos to add"}
              </StyledButton>
            </YStack>
          )}
        </YStack>
      </YStack>
    </Modal>
  );
}

// Per-day section header ("Today", "Yesterday", "Sat, Nov 22", ...) with a
// "Select" / "Deselect" toggle for the day's not-yet-added photos.
const DayHeader = memo(function DayHeader({
  title,
  assetIds,
  canSelect,
  allSelected,
  onToggleDay,
}: {
  title: string;
  assetIds: string[];
  canSelect: boolean;
  allSelected: boolean;
  onToggleDay: (assetIds: string[]) => void;
}) {
  return (
    <XStack
      height={DayHeaderHeight}
      paddingHorizontal="$3"
      alignItems="center"
      justifyContent="space-between"
    >
      <StyledText fontSize="$5" fontWeight="600">
        {title}
      </StyledText>
      {canSelect && (
        <Pressable
          onPress={() => onToggleDay(assetIds)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={`${allSelected ? "Deselect" : "Select"} ${title}`}
        >
          <StyledText fontSize="$3" color="$orange9">
            {allSelected ? "Deselect" : "Select"}
          </StyledText>
        </Pressable>
      )}
    </XStack>
  );
});

// Memoized so selecting one photo only re-renders the cells whose state
// actually changed, not the whole visible grid.
const PhotoCell = memo(function PhotoCell({
  uri,
  isVideo,
  duration,
  added,
  isSelected,
  selectionIndex,
  cellSize,
  assetId,
  onPress,
}: {
  uri: string;
  isVideo: boolean;
  duration: number;
  added: boolean;
  isSelected: boolean;
  selectionIndex: number;
  cellSize: number;
  assetId: string;
  onPress: (id: string) => void;
}) {
  return (
    <Pressable
      onPress={() => onPress(assetId)}
      style={{
        width: cellSize,
        height: cellSize,
        marginRight: CellGap,
        marginBottom: CellGap,
        // Neutral backing so a not-yet-decoded cell reads as a gray tile rather
        // than a blank white square while its thumbnail loads.
        backgroundColor: "#3a3a3a",
      }}
    >
      <ExpoImage
        source={uri}
        style={{ width: "100%", height: "100%" }}
        contentFit="cover"
        // PhotoKit (ph://) and remote thumbnails: request the small grid-sized
        // representation, which iOS serves from its always-local thumbnail
        // cache, so something shows even on a flaky/no connection (matching the
        // native picker) instead of blocking on a full iCloud download.
        recyclingKey={assetId}
        cachePolicy="memory-disk"
        transition={120}
        allowDownscaling
        priority="low"
      />

      {/* Video duration badge */}
      {isVideo && (
        <XStack
          position="absolute"
          bottom={4}
          right={4}
          backgroundColor="rgba(0,0,0,0.6)"
          paddingHorizontal={4}
          borderRadius={4}
          alignItems="center"
          gap={2}
        >
          <Icon name="videocam" size={10} color="white" />
          <StyledText color="white" fontSize={10}>
            {formatDuration(duration)}
          </StyledText>
        </XStack>
      )}

      {/* Already-added overlay: dim + checkmark, not selectable */}
      {added && (
        <StyledView
          position="absolute"
          top={0}
          left={0}
          right={0}
          bottom={0}
          backgroundColor="rgba(0,0,0,0.55)"
          alignItems="center"
          justifyContent="center"
        >
          <Icon
            name="checkmark-circle"
            type={IconType.Ionicons}
            size={28}
            color="white"
          />
          <StyledText color="white" fontSize={10} marginTop={2}>
            added
          </StyledText>
        </StyledView>
      )}

      {/* Selection badge */}
      {!added && (
        <StyledView
          position="absolute"
          top={6}
          right={6}
          width={22}
          height={22}
          borderRadius={11}
          borderWidth={1.5}
          borderColor="white"
          backgroundColor={isSelected ? "$orange9" : "rgba(0,0,0,0.25)"}
          alignItems="center"
          justifyContent="center"
        >
          {isSelected && (
            <StyledText color="white" fontSize={11} bold>
              {selectionIndex + 1}
            </StyledText>
          )}
        </StyledView>
      )}
    </Pressable>
  );
});

function formatDuration(seconds: number): string {
  if (!seconds || seconds < 0) {
    return "0:00";
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}
