// ABOUTME: Renders one block as a compact search result with its matching words marked.
// ABOUTME: Shows a small preview, the matching text, and where the block lives.
import { memo } from "react";
import { Pressable, Text } from "react-native";
import { XStack, YStack, useTheme } from "tamagui";
import { Block } from "../utils/dataTypes";
import { getRelativeDate } from "../utils/date";
import { BlockType } from "../utils/mimeTypes";
import {
  BlockTypeLabels,
  getBlockResultText,
  splitByMatches,
} from "../utils/searchResults";
import { AspectRatioImage, Icon, StyledText } from "./Themed";

const PreviewSize = 56;

const PreviewIcons = {
  [BlockType.Text]: "document-text-outline",
  [BlockType.Image]: "image-outline",
  [BlockType.Link]: "link-outline",
  [BlockType.Video]: "videocam-outline",
  [BlockType.Audio]: "musical-notes-outline",
  [BlockType.Document]: "document-outline",
} as const;

export function HighlightedText({
  text,
  terms,
}: {
  text: string;
  terms: string[];
}) {
  const theme = useTheme();
  return (
    <>
      {splitByMatches(text, terms).map((part, index) =>
        part.isMatch ? (
          // A plain Text takes its size from the text around it.
          <Text
            key={index}
            style={{
              backgroundColor: theme.yellow6?.get(),
              color: theme.color?.get(),
            }}
          >
            {part.text}
          </Text>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

function BlockPreview({ block: { type, content } }: { block: Block }) {
  const hasImage =
    Boolean(content) && [BlockType.Image, BlockType.Link].includes(type);
  return (
    <YStack
      width={PreviewSize}
      height={PreviewSize}
      borderRadius="$2"
      overflow="hidden"
      backgroundColor="$gray4"
      alignItems="center"
      justifyContent="center"
    >
      {hasImage ? (
        <AspectRatioImage
          uri={content}
          otherProps={{
            aspectRatio: 1,
            resizeMode: "cover",
            width: PreviewSize,
            height: PreviewSize,
          }}
        />
      ) : (
        <Icon name={PreviewIcons[type]} size={22} color="$gray10" />
      )}
    </YStack>
  );
}

export const BlockSearchResult = memo(function BlockSearchResult({
  block,
  terms,
  collectionTitles,
  onPress,
}: {
  block: Block;
  terms: string[];
  collectionTitles?: Map<string, string>;
  onPress: (blockId: string) => void;
}) {
  const { title, snippet } = getBlockResultText(block, terms);
  const collections = block.collectionIds
    .map((id) => collectionTitles?.get(id))
    .filter(Boolean)
    .join(", ");

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${BlockTypeLabels[block.type]}: ${title}`}
      onPress={() => onPress(block.id)}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <XStack gap="$3" paddingHorizontal="$3" paddingVertical="$2.5">
        <BlockPreview block={block} />
        <YStack flex={1} justifyContent="center">
          <StyledText numberOfLines={snippet ? 1 : 2}>
            <HighlightedText text={title} terms={terms} />
          </StyledText>
          {snippet && (
            <StyledText size="$3" color="$gray11" numberOfLines={2}>
              <HighlightedText text={snippet} terms={terms} />
            </StyledText>
          )}
          <StyledText metadata numberOfLines={1}>
            {getRelativeDate(block.createdAt)}
            {collections ? (
              <>
                {" · "}
                <HighlightedText text={collections} terms={terms} />
              </>
            ) : null}
          </StyledText>
        </YStack>
      </XStack>
    </Pressable>
  );
});
