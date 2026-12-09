// ABOUTME: Shows the user's matching Are.na channels under collection search results.
// ABOUTME: Picking a channel imports it as a collection and hands back the new id.
import { useContext, useState } from "react";
import { Alert, Pressable } from "react-native";
import { Spinner, XStack, YStack } from "tamagui";
import {
  ArenaChannelInfo,
  rawArenaChannelToCollection,
} from "../../utils/arena";
import { DatabaseContext } from "../../utils/db";
import { ErrorsContext } from "../../utils/errors";
import { useArenaChannelSuggestions } from "../../utils/hooks/useArenaChannelSuggestions";
import { CollectionThumbnail } from "../CollectionSummary";
import { StyledText } from "../Themed";
import { ArenaChannelSummary } from "./ArenaChannelSummary";

export function ArenaChannelSearchResults({
  searchValue,
  onImported,
  horizontal,
}: {
  searchValue: string;
  // Called with the new local collection id once the channel is imported.
  onImported: (collectionId: string) => void;
  horizontal?: boolean;
}) {
  const { tryImportArenaChannel } = useContext(DatabaseContext);
  const { logError } = useContext(ErrorsContext);
  const { channels, isLoading } = useArenaChannelSuggestions(searchValue);
  const [importingId, setImportingId] = useState<number | null>(null);

  async function onPickChannel(channel: ArenaChannelInfo) {
    if (importingId !== null) {
      return;
    }
    setImportingId(channel.id);
    try {
      const { collectionId } = await tryImportArenaChannel(
        channel.id.toString(),
      );
      onImported(collectionId);
    } catch (err) {
      logError(err);
      Alert.alert(
        `Couldn't import "${channel.title}" from Are.na. Try again later.`,
      );
    } finally {
      setImportingId(null);
    }
  }

  if (!searchValue.trim() || (!isLoading && channels.length === 0)) {
    return null;
  }

  const label = (
    <XStack alignItems="center" gap="$2" paddingHorizontal="$2">
      <StyledText size="$1" color="$gray11">
        From Are.na
      </StyledText>
      {isLoading && <Spinner size="small" color="$orange9" />}
    </XStack>
  );

  if (horizontal) {
    return (
      <XStack gap="$2" alignItems="center">
        {channels.length === 0 && label}
        {channels.map((channel) => (
          <Pressable
            key={channel.id}
            onPress={() => onPickChannel(channel)}
            disabled={importingId !== null}
          >
            <YStack opacity={importingId === channel.id ? 0.5 : 1}>
              <CollectionThumbnail
                collection={rawArenaChannelToCollection(channel)}
                viewProps={{ borderColor: "$gray7", borderStyle: "dashed" }}
              />
              {importingId === channel.id && (
                <YStack
                  position="absolute"
                  top={0}
                  bottom={0}
                  left={0}
                  right={0}
                  alignItems="center"
                  justifyContent="center"
                >
                  <Spinner size="small" color="$orange9" />
                </YStack>
              )}
            </YStack>
          </Pressable>
        ))}
      </XStack>
    );
  }

  return (
    <YStack gap="$1" marginTop="$3">
      {label}
      {channels.map((channel) => (
        <Pressable
          key={channel.id}
          onPress={() => onPickChannel(channel)}
          disabled={importingId !== null}
        >
          <XStack
            alignItems="center"
            opacity={importingId === channel.id ? 0.5 : 1}
          >
            <YStack flex={1}>
              <ArenaChannelSummary channel={channel} />
            </YStack>
            {importingId === channel.id && (
              <Spinner size="small" color="$orange9" marginRight="$2" />
            )}
          </XStack>
        </Pressable>
      ))}
    </YStack>
  );
}
