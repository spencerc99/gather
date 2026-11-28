import { useLocalSearchParams } from "expo-router";
import { BlockDetailView } from "../../../components/BlockDetailView";
import { useBlock } from "../../../utils/db";
import { Spinner } from "tamagui";
import { StyledView } from "../../../components/Themed";

export default function BlockDetailScreen() {
  const { id } = useLocalSearchParams();
  const { data: block, isLoading } = useBlock(id.toString());

  return (
    <StyledView flex={1}>
      {!block || isLoading ? (
        <Spinner size="large" color="$orange9" />
      ) : (
        <BlockDetailView block={block} />
      )}
    </StyledView>
  );
}
