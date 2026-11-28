// ABOUTME: Links newly created local collections to freshly created Are.na channels.
// ABOUTME: Keeps a persisted queue of collections whose channel creation must be retried.
import { ArenaChannelCollectionInfo, RemoteSourceType } from "./dataTypes";

export interface ArenaAutoLinkStore {
  get: () => string[];
  set: (collectionIds: string[]) => void;
}

interface CreatedArenaChannel {
  id: number;
  slug?: string;
}

export interface ArenaAutoLinkDeps {
  accessToken: string;
  store: ArenaAutoLinkStore;
  // Collections with a channel request in flight; shared between the
  // create-time attempt and the retry pass so neither duplicates a channel.
  inFlight: Set<string>;
  createChannel: (opts: {
    accessToken: string;
    title: string;
  }) => Promise<{ newChannel: CreatedArenaChannel }>;
  linkCollection: (
    collectionId: string,
    remoteSourceInfo: ArenaChannelCollectionInfo,
  ) => Promise<unknown>;
  onError?: (error: unknown) => void;
}

export function shouldAutoLinkNewCollection({
  enabled,
  arenaAccessToken,
  remoteSourceType,
}: {
  enabled: boolean | null | undefined;
  arenaAccessToken: string | null | undefined;
  remoteSourceType?: RemoteSourceType | null;
}): boolean {
  // Imported channels already carry a remote source and must not get a second one.
  return Boolean(enabled && arenaAccessToken && !remoteSourceType);
}

/** Queues a collection for `retryPendingArenaAutoLinks`, e.g. when offline. */
export function queuePendingArenaAutoLink(
  store: ArenaAutoLinkStore,
  collectionId: string,
) {
  const pending = store.get();
  if (!pending.includes(collectionId)) {
    store.set([...pending, collectionId]);
  }
}

function removePending(store: ArenaAutoLinkStore, collectionId: string) {
  const pending = store.get();
  if (pending.includes(collectionId)) {
    store.set(pending.filter((id) => id !== collectionId));
  }
}

async function linkToNewChannel(
  collectionId: string,
  title: string,
  deps: ArenaAutoLinkDeps,
): Promise<ArenaChannelCollectionInfo> {
  const { newChannel } = await deps.createChannel({
    accessToken: deps.accessToken,
    title,
  });
  const remoteSourceInfo: ArenaChannelCollectionInfo = {
    arenaId: newChannel.id.toString(),
    ...(newChannel.slug ? { arenaSlug: newChannel.slug } : {}),
    arenaClass: "Collection",
  };
  await deps.linkCollection(collectionId, remoteSourceInfo);
  return remoteSourceInfo;
}

/**
 * Creates an Are.na channel for a new collection and links it. The collection
 * is queued before the request so a failure (offline, API error, app killed)
 * leaves it for `retryPendingArenaAutoLinks`. Never throws.
 */
export async function autoLinkNewCollection(
  { collectionId, title }: { collectionId: string; title: string },
  deps: ArenaAutoLinkDeps,
): Promise<ArenaChannelCollectionInfo | null> {
  queuePendingArenaAutoLink(deps.store, collectionId);
  if (deps.inFlight.has(collectionId)) {
    return null;
  }
  deps.inFlight.add(collectionId);
  try {
    const info = await linkToNewChannel(collectionId, title, deps);
    removePending(deps.store, collectionId);
    return info;
  } catch (error) {
    deps.onError?.(error);
    return null;
  } finally {
    deps.inFlight.delete(collectionId);
  }
}

/**
 * Retries queued auto-links. Collections that were deleted or have since been
 * linked another way are dropped from the queue. Stops at the first failure,
 * since the remaining requests would most likely fail the same way.
 */
export async function retryPendingArenaAutoLinks(
  deps: ArenaAutoLinkDeps & {
    getCollection: (collectionId: string) => Promise<{
      title: string;
      remoteSourceType?: RemoteSourceType | null;
    } | null>;
  },
): Promise<{ linked: number; remaining: number }> {
  let linked = 0;
  for (const collectionId of deps.store.get()) {
    if (deps.inFlight.has(collectionId)) {
      continue;
    }
    let collection;
    try {
      collection = await deps.getCollection(collectionId);
    } catch {
      collection = null;
    }
    if (!collection || collection.remoteSourceType) {
      removePending(deps.store, collectionId);
      continue;
    }

    deps.inFlight.add(collectionId);
    try {
      await linkToNewChannel(collectionId, collection.title, deps);
      removePending(deps.store, collectionId);
      linked++;
    } catch (error) {
      deps.onError?.(error);
      break;
    } finally {
      deps.inFlight.delete(collectionId);
    }
  }
  return { linked, remaining: deps.store.get().length };
}
