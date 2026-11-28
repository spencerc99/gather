import { Stack, useLocalSearchParams } from "expo-router";
import { Spinner } from "tamagui";
import { HeaderIcon } from "../../(tabs)/_layout";
import { CollectionDetailView } from "../../../components/CollectionDetailView";
import { useCollection } from "../../../utils/db";

export function CollectionDetailsHeaderLink({ id }: { id: string }) {
  return (
    <HeaderIcon
      href={{
        pathname: "/collection/[id]",
        params: { id: id.toString() },
      }}
      icon="gear"
    />
  );
}

export default function CollectionDetailScreen() {
  const { id } = useLocalSearchParams();

  const { data: collection } = useCollection(id.toString());

  // Only block on the first load. Gating on isFetching unmounted the whole
  // detail view (losing scroll and in-progress edits) on every background
  // refetch or invalidation of this collection.
  if (!collection) {
    return <Spinner size="large" color="$orange4" />;
  }

  return (
    <>
      <Stack.Screen
        options={{
          title: "",
        }}
      />
      <CollectionDetailView collection={collection} />
    </>
  );
}
