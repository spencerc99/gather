// ABOUTME: Provides Basket's local SQLite data access and React query bindings.
// ABOUTME: Stores blocks, collections, and their connections while syncing remote sources.
import { InteractionManager, Platform } from "react-native";
import { getBlockSearchFilter } from "./blockSearch";
import {
  InfiniteData,
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import * as FileSystem from "expo-file-system";
import * as SQLite from "expo-sqlite";
import { ErrorsContext } from "./errors";
import {
  GatherArenaAttribution,
  getBlock as getArenaBlock,
  getChannelItems,
  getPendingCollectionUpdates,
  RawArenaBlock,
  rawArenaBlocksToBlockInsertInfo,
  recordPendingBlockUpdate,
  recordPendingCollectionUpdate,
  removePendingCollectionUpdate,
  updateArenaChannel,
} from "./arena";
import {
  PropsWithChildren,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useDebounce, useDebounceValue } from "tamagui";
import { ShareIntent } from "../hooks/useShareIntent";
import {
  ArenaChannelInfo,
  createBlock as createBlockArena,
  createChannel,
  getBlock as getBlockArena,
  getChannelInfo,
  getChannelInfoFromUrl,
  getPendingBlockUpdates,
  removeBlockFromChannel,
  removePendingBlockUpdate,
  updateArenaBlock,
} from "./arena";
import {
  CollectionToReviewKey,
  getLastSyncedInfoForChannel,
  getPendingArenaAutoLinks,
  setPendingArenaAutoLinks,
  getLastSyncedRemoteInfo,
  updateLastSyncedInfoForChannel,
  useStickyValue,
} from "./mmkv";
import { PHOTOS_FOLDER, intializeFilesystemFolder } from "./blobs";
import {
  ArenaImportInfo,
  Block,
  BlockConnectionInsertInfo,
  BlockEditInfo,
  BlockInsertInfo,
  BlockWithCollectionInfo,
  BlocksInsertInfo,
  Collection,
  CollectionBlock,
  CollectionEditInfo,
  CollectionInsertInfo,
  Connection,
  ConnectionInsertInfo,
  InsertBlockConnection,
  RemoteSourceInfo,
  RemoteSourceType,
  SortType,
} from "./dataTypes";
import { convertDbTimestampToDate } from "./date";
import { Indices, Migrations, migrateAmpersandEscape } from "./db/migrations";
import { BlockType, FileBlockTypes } from "./mimeTypes";
import { hasPendingArenaConnections } from "./arenaSync";
import { createBlockBatch } from "./blockBatch";
import { isArenaNotFoundError } from "./arenaRequests";
import { runArenaPull } from "./arenaPull";
import { createArenaPullStore } from "./arenaPullDatabase";
import {
  arenaPullClient,
  consumeArenaBackgroundChanges,
  createArenaPullState,
} from "./arenaPullRuntime";
import { UserContext } from "./user";
import { ensure, ensureUnreachable } from "./react";
import { NetworkContext } from "./network";
import { getCreatedByForRemote } from "./remote";
import {
  getEscapedSearchString,
  mapBlockContentToPath,
  mapDbBlockToBlock,
  mapSnakeCaseToCamelCaseProperties,
} from "./dbUtils";
import { getBlockSortClause } from "./blockSort";
import {
  getArenaRecoveryCollectionInfos,
  getArenaImageReplacementState,
  isArenaUploadErrorBlock,
} from "./arenaRecovery";
import { useIsAppActive } from "./appActivity";
import { AppSettingType, getAppSetting } from "./appSettings";
import {
  ArenaAutoLinkDeps,
  autoLinkNewCollection,
  queuePendingArenaAutoLink,
  retryPendingArenaAutoLinks,
  shouldAutoLinkNewCollection,
} from "./arenaAutoLink";

const SQLiteBusyTimeoutMs = 5000;

function openDatabase() {
  if (Platform.OS === "web") {
    const webDatabase = {
      runAsync: async () => ({ lastInsertRowId: 0, changes: 0 }),
      getFirstAsync: async () => null,
      getAllAsync: async () => [],
      withExclusiveTransactionAsync: async (
        task: (transaction: SQLite.SQLiteDatabase) => Promise<void>,
      ) => task(webDatabase as unknown as SQLite.SQLiteDatabase),
    };
    return webDatabase as unknown as SQLite.SQLiteDatabase;
  }

  const db = SQLite.openDatabaseSync("db.db");
  // Expo SQLite sets no busy timeout, so a write that meets another
  // connection's lock fails at once with "database is locked". Every exclusive
  // transaction opens its own connection, so set the timeout on each of them
  // too; otherwise a block save that overlaps an Are.na sync write is dropped.
  db.execSync(`PRAGMA busy_timeout = ${SQLiteBusyTimeoutMs};`);
  const withExclusiveTransactionAsync = db.withExclusiveTransactionAsync.bind(db);
  db.withExclusiveTransactionAsync = (task) =>
    withExclusiveTransactionAsync(async (transaction) => {
      await transaction.execAsync(
        `PRAGMA busy_timeout = ${SQLiteBusyTimeoutMs};`,
      );
      await task(transaction);
    });
  return db;
}

const db = openDatabase();

function inParam(sql: string, arr: (string | number | null)[]) {
  // TODO: this needs to handle adding quotes if a string (also this doesn't handle null?)
  // if arr == string[], then surround with single quotes
  const transformedArr = arr.map((item) => {
    if (typeof item === "string") {
      return `'${item}'`;
    }
    return item;
  });
  return sql.replace("?#", transformedArr.join(","));
}

function mapDbCollectionToCollection(collection: any): Collection {
  const collectionMappedToCamelCase =
    mapSnakeCaseToCamelCaseProperties(collection);
  // @ts-ignore
  return {
    ...collectionMappedToCamelCase,
    // TODO: resolve schema so you dont have to do this because its leading to a lot of confusing errors downstraem from types
    id: collection.id.toString(),
    createdAt: convertDbTimestampToDate(collection.created_timestamp),
    updatedAt: convertDbTimestampToDate(collection.updated_timestamp),
    createdBy: collection.created_by,
    lastConnectedAt: collection.last_connected_at
      ? convertDbTimestampToDate(collection.last_connected_at)
      : undefined,
    remoteSourceType:
      collectionMappedToCamelCase.remoteSourceType as RemoteSourceType,
    remoteSourceInfo: collectionMappedToCamelCase.remoteSourceInfo
      ? (JSON.parse(
          collectionMappedToCamelCase.remoteSourceInfo,
        ) as RemoteSourceInfo)
      : null,
    // TODO: add collaborators
    collaborators: [],
  } as Collection;
}

const BlockInsertChunkSize = 10;
function chunkArray<T>(arr: T[], chunkSize: number): T[][] {
  const chunks = [];
  for (let i = 0; i < arr.length; i += chunkSize) {
    chunks.push(arr.slice(i, i + chunkSize));
  }
  return chunks;
}

export const BlockSelectLimit = 15;
const CollectionSelectLimit = 15;

interface GetBlocksOptions {
  page?: number | null;
  whereClause?: string;
  havingClause?: string;
  sortType?: SortType;
  seed?: number;
  search?: string;
}
type GetCollectionsOptions = GetBlocksOptions;
interface ArenaCollectionInfo {
  collectionId: string;
  channelId: string;
}

export interface ArenaUploadRepairResult {
  scanned: number;
  found: number;
  repaired: number;
  errors: string[];
}

export interface ArenaUploadRepairProgress {
  phase: "checking" | "uploading" | "processing" | "cleaning" | "complete";
  current: number;
  total: number;
  found: number;
  repaired: number;
  blockId?: string;
  processingAttempt?: number;
}

type ArenaUploadRepairProgressHandler = (
  progress: ArenaUploadRepairProgress,
) => void;

interface DatabaseContextProps {
  getBlocks: (opts?: GetBlocksOptions) => Promise<Block[]>;
  // localBlocks: Block[] | null;
  createBlocks: (
    blocks: BlocksInsertInfo,
  ) => Promise<Array<{ blockId: string; created: boolean }>>;
  getBlock: (blockId: string) => Promise<Block>;
  updateBlock: (opts: {
    blockId: string;
    editInfo: BlockEditInfo;
  }) => Promise<Block | undefined>;
  deleteBlock: (id: string) => void;
  getConnectionsForBlock: (blockId: string) => Promise<Connection[]>;

  getCollections: (opts?: GetCollectionsOptions) => Promise<Collection[]>;
  getArenaCollectionIds: () => Promise<Set<string>>;
  createCollection: (collection: CollectionInsertInfo) => Promise<string>;
  updateCollection: (opts: {
    collectionId: string;
    editInfo: CollectionEditInfo;
    ignoreRemoteUpdate?: boolean;
    noInvalidation?: boolean;
  }) => Promise<Collection | undefined>;
  getCollectionItems: (
    collectionId: string,
    options?: GetBlocksOptions,
  ) => Promise<CollectionBlock[]>;
  syncNewRemoteItems: (
    collectionId: string,
  ) => Promise<{ itemsAdded: number; collectionUpdated: boolean } | undefined>;
  syncAllRemoteItems: (
    collectionId: string,
  ) => Promise<{ itemsAdded: number; collectionUpdated: boolean } | undefined>;
  syncBlockToArena: (
    block: Block,
    collectionInfos: ArenaCollectionInfo[],
  ) => Promise<RawArenaBlock | undefined>;
  getCollection: (collectionId: string) => Promise<Collection>;
  deleteCollection: (id: string) => Promise<void>;
  fullDeleteCollection: (id: string) => Promise<void>;

  addConnections({
    blockId,
    connections,
  }: Pick<ConnectionInsertInfo, "blockId"> & {
    connections: BlockConnectionInsertInfo[];
  }): Promise<void>;
  upsertConnections(connections: ConnectionInsertInfo[]): Promise<void>;
  replaceConnections(blockId: string, collectionIds: string[]): Promise<void>;

  // share intent
  setShareIntent: (intent: ShareIntent | null) => void;
  shareIntent: ShareIntent | null;

  // arena
  tryImportArenaChannel: (
    arenaChannel: string | ArenaChannelInfo,
    selectedCollection?: string,
  ) => Promise<ArenaImportInfo>;

  // cleanup utilities
  getUnconnectedBlockCount: () => Promise<number>;
  deleteUnconnectedBlocks: () => Promise<number>;
  offloadCollectionBlocks: (collectionId: string) => Promise<{
    offloadedCount: number;
    failedCount: number;
  }>;
  mergeCollections: (opts: {
    sourceId: string;
    targetId: string;
  }) => Promise<{ mergedCount: number; skippedDuplicates: number }>;

  // internal
  db: SQLite.SQLiteDatabase;
  initDatabases: () => Promise<void>;
  trySyncPendingArenaBlocks: () => void;
  trySyncNewArenaBlocks: () => void;
  getPendingArenaBlocks: () => any;
  findAndCleanDuplicates: () => Promise<{
    found: number;
    deletedLocal: number;
    deletedRemote: number;
    errors: string[];
  }>;
  countDuplicates: () => Promise<number>;
  repairArenaUploadErrors: (
    onProgress: ArenaUploadRepairProgressHandler,
  ) => Promise<ArenaUploadRepairResult>;
  selectedReviewCollection: string | null;
  setSelectedReviewCollection: (collectionId: string | null) => void;
  getExistingAssetIds: (
    assetIds: (string | null | undefined)[],
  ) => Promise<string[]>;
}

export const DatabaseContext = createContext<DatabaseContextProps>({
  createBlocks: async () => {
    throw new Error("not yet loaded");
  },
  getBlock: async () => {
    throw new Error("not yet loaded");
  },
  updateBlock: async () => {
    throw new Error("not yet loaded");
  },
  deleteBlock: () => {},

  getConnectionsForBlock: async () => [],

  createCollection: async () => {
    throw new Error("not yet loaded");
  },
  updateCollection: async () => {
    throw new Error("not yet loaded");
  },
  getCollection: async () => {
    throw new Error("not yet loaded");
  },
  deleteCollection: async () => {},
  fullDeleteCollection: async () => {},
  getCollectionItems: async () => [],
  syncNewRemoteItems: async () => {
    throw new Error("not yet loaded");
  },
  syncAllRemoteItems: async () => {
    throw new Error("not yet loaded");
  },
  syncBlockToArena: async () => {
    throw new Error("not yet loaded");
  },

  addConnections: async () => {},
  upsertConnections: async () => {},
  replaceConnections: async () => {},

  setShareIntent: () => {},
  shareIntent: null,

  tryImportArenaChannel: async () => {
    throw new Error("not yet loaded");
  },

  getUnconnectedBlockCount: async () => 0,
  deleteUnconnectedBlocks: async () => 0,
  offloadCollectionBlocks: async () => ({ offloadedCount: 0, failedCount: 0 }),
  mergeCollections: async () => ({ mergedCount: 0, skippedDuplicates: 0 }),

  db,
  initDatabases: async () => {},
  trySyncPendingArenaBlocks: () => {},
  trySyncNewArenaBlocks: () => {},
  getPendingArenaBlocks: () => {},
  findAndCleanDuplicates: async () => ({
    found: 0,
    deletedLocal: 0,
    deletedRemote: 0,
    errors: [],
  }),
  countDuplicates: async () => 0,
  repairArenaUploadErrors: async (_onProgress) => ({
    scanned: 0,
    found: 0,
    repaired: 0,
    errors: [],
  }),
  selectedReviewCollection: null,
  setSelectedReviewCollection: () => {},
  getBlocks: async (opts) => {
    return [];
  },
  getCollections: async (opts) => {
    return [];
  },
  getArenaCollectionIds: () => {
    throw new Error("Function not implemented.");
  },
  getExistingAssetIds: async () => {
    return [];
  },
});

function camelCaseToSnakeCase(str: string) {
  return str.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function mapEditValueToSql(
  key: string,
  value: unknown,
): SQLite.SQLiteBindValue {
  if (value === undefined || value === null) {
    return null;
  }
  if (key === "remoteSourceInfo" || key === "locationData") {
    return JSON.stringify(value);
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  throw new Error(`Cannot store ${key} in SQLite`);
}

export function invalidateBlockFeeds(
  queryClient: QueryClient,
  collectionId: string | undefined,
) {
  queryClient.invalidateQueries({ queryKey: ["blocks", { collectionId }] });
  queryClient.invalidateQueries({
    queryKey: ["blocks", { collectionId: undefined }],
  });
  queryClient.invalidateQueries({
    queryKey: ["blocks", { type: "uncategorized" }],
  });
  queryClient.invalidateQueries({ queryKey: ["blocks", "count"] });
}

export function invalidateAllBlockFeeds(queryClient: QueryClient) {
  queryClient.invalidateQueries({
    predicate: (query) => {
      const key = query.queryKey;
      if (key[0] !== "blocks") return false;
      if (key[1] === "count") return true;
      if (key[1] && typeof key[1] === "object") {
        const arg = key[1] as Record<string, unknown>;
        return !("blockId" in arg);
      }
      return false;
    },
  });
}

export function DatabaseProvider({ children }: PropsWithChildren<{}>) {
  const { currentUser, arenaAccessToken } = useContext(UserContext);
  const { isConnected } = useContext(NetworkContext);
  const [selectedReviewCollection, setSelectedReviewCollection] =
    useStickyValue<string | null>(CollectionToReviewKey, null);
  const queuedBlocksToSync = useRef<Set<string>>(new Set<string>());
  const arenaAutoLinksInFlight = useRef<Set<string>>(new Set<string>());
  const isAppActive = useIsAppActive();

  // Ref to keep track of whether the sync is already running
  const isSyncingRef = useRef(false);
  const { logError } = useContext(ErrorsContext);
  // Queue to store the triggers
  const triggerQueueRef = useRef<(() => void)[]>([]);

  // Function to trigger the sync. Returns a promise that resolves when this
  // sync invocation completes, ensuring callers can properly await sync.
  const triggerBlockSync = (): Promise<void> => {
    return new Promise<void>((resolve) => {
      const syncFunction = async () => {
        isSyncingRef.current = true;
        try {
          await trySyncPendingArenaBlocks();
        } catch (err) {
          logError(err);
        } finally {
          // Start next queued sync before clearing the flag so there's
          // never a window where isSyncingRef is false while work remains.
          const nextTrigger = triggerQueueRef.current.shift();
          if (nextTrigger) {
            nextTrigger();
          } else {
            isSyncingRef.current = false;
          }
          resolve();
        }
      };

      if (!isSyncingRef.current) {
        syncFunction();
      } else {
        triggerQueueRef.current.push(syncFunction);
      }
    });
  };
  const triggerBlockSyncRef = useRef(triggerBlockSync);
  triggerBlockSyncRef.current = triggerBlockSync;
  const triggerLatestBlockSync = useCallback(
    () => triggerBlockSyncRef.current(),
    [],
  );
  const debouncedTriggerBlockSync = useDebounce(
    triggerLatestBlockSync,
    10 * 1000, // batch updates every 10 seconds
  );

  useEffect(() => {
    InteractionManager.runAfterInteractions(async () => {
      await Promise.all([initDatabases(), intializeFilesystemFolder(), ,]);
    });
  }, []);

  useEffect(() => {
    // TODO: change this to only when you go to the collection? or only for most recent collections? i think this is freezing up the app on start
    if (!currentUser || !arenaAccessToken) {
      return;
    }
    InteractionManager.runAfterInteractions(async () => {
      await syncWithArena();
    });
  }, [arenaAccessToken, currentUser?.id]);

  useEffect(() => {
    // Retry auto-created Are.na channels once connectivity returns.
    if (
      !isConnected ||
      !arenaAccessToken ||
      getPendingArenaAutoLinks().length === 0 ||
      !getAppSetting(AppSettingType.AutoSyncNewCollectionsToArena)
    ) {
      return;
    }
    void debouncedTriggerBlockSync();
  }, [isConnected, arenaAccessToken]);

  const queryClient = useQueryClient();

  useEffect(() => {
    if (!isAppActive || !consumeArenaBackgroundChanges()) {
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["collections"] });
    invalidateAllBlockFeeds(queryClient);
    queryClient.invalidateQueries({ queryKey: ["connections"] });
  }, [isAppActive, queryClient]);

  async function initDatabases() {
    await db.withExclusiveTransactionAsync(async (transaction) => {
      // Set up tables
      // TODO: figure out id scheme
      try {
        await Promise.all([
          transaction.runAsync(
            `CREATE TABLE IF NOT EXISTS blocks (
              id integer PRIMARY KEY AUTOINCREMENT,
              title varchar(128),
              content TEXT NOT NULL,
              description TEXT,
              type varchar(128) NOT NULL,
              content_type varchar(128),
              local_asset_id varchar(128), 
              source TEXT,
              remote_source_type varchar(128),
              remote_source_info blob,
              created_timestamp timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
              updated_timestamp timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
              deletion_timestamp timestamp,
              created_by TEXT NOT NULL,
              arena_id VARCHAR(24) AS (json_extract(remote_source_info, '$.arenaId'))
          );`,
          ),
          transaction.runAsync(
            `CREATE TABLE IF NOT EXISTS collections (
              id integer PRIMARY KEY AUTOINCREMENT,
              title varchar(128) NOT NULL,
              description TEXT,
              thumbnail TEXT,
              created_timestamp timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
              updated_timestamp timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
              created_by TEXT NOT NULL,
              remote_source_type varchar(128),
              remote_source_info blob ,
              arena_id VARCHAR(24) AS (json_extract(remote_source_info, '$.arenaId'))
          );`,
          ),
        ]);

        await transaction.runAsync(
          `CREATE TABLE IF NOT EXISTS connections(
              block_id integer NOT NULL,
              collection_id integer NOT NULL,
              created_timestamp timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
              created_by TEXT NOT NULL,
              remote_created_at timestamp,
              remote_connected_at_datetime AS (datetime(remote_created_at)),
  
              PRIMARY KEY (block_id, collection_id),
              FOREIGN KEY (block_id) REFERENCES blocks(id),
              FOREIGN KEY (collection_id) REFERENCES collections(id)
          );`,
        );

        // await migrateAmpersandEscape(db);

        // Perform migrations
        for (const migration of Migrations) {
          // this is to handle alter table add column when columns already exists
          try {
            await transaction.runAsync(migration);
          } catch (err: unknown) {
            if ((err as Error).message.includes("duplicate column name")) {
              continue;
            }
            throw err;
          }
        }

        // Create indices
        for (const index of Indices) {
          await transaction.runAsync(index);
        }
      } catch (err) {
        logError(err);
      }
    });
  }

  const createBlocksBase = async ({
    blocksToInsert,
    collectionId,
  }: BlocksInsertInfo): Promise<
    Array<{ blockId: string; created: boolean }>
  > => {
    // TODO: change to use insertBlocks
    const blockInfos = await createBlockBatch(blocksToInsert, createBlock);
    const blockIds = blockInfos.map(({ blockId }) => blockId);

    if (collectionId) {
      const blockConnections = blockIds.map((blockId, idx) => ({
        blockId: blockId,
        // TODO: this is kinda jank, should really be using directly from arena item
        // but because we are doing the logic to extract that into this its effectively
        // the same info
        remoteCreatedAt: blocksToInsert[idx].remoteConnectedAt,
        createdBy: blocksToInsert[idx].connectedBy || currentUser!.id,
      }));
      await addConnectionsToCollection({ collectionId, blockConnections });
    }
    return blockInfos;
  };

  const createBlocksMutation = useMutation({
    mutationFn: createBlocksBase,
    onSuccess: (blockInfos, { collectionId }) => {
      const createdCount = blockInfos.filter((b) => b.created).length;
      if (createdCount === 0) {
        return;
      }
      invalidateBlockFeeds(queryClient, collectionId);
      queryClient.invalidateQueries({ queryKey: ["collections"] });
    },
    onError: (err, { collectionId }) => {
      console.error("Error creating blocks:", err);
      invalidateBlockFeeds(queryClient, collectionId);
      queryClient.invalidateQueries({ queryKey: ["collections"] });
    },
  });
  const createBlocks = createBlocksMutation.mutateAsync;

  // Returns 1 if a block was created, 0 if not;
  const createBlock = async ({
    collectionsToConnect: connections,
    ...block
  }: BlockInsertInfo): Promise<{ blockId: string; created: boolean }> => {
    let insertId: number | undefined;
    let blockCreated = false;

    await db.withExclusiveTransactionAsync(async (transaction) => {
      const insertedBlock = await transaction.getFirstAsync<{ id: number }>(
        `
        INSERT INTO blocks (
          title,
          description,
          content,
          type,
          content_type,
          source,
          remote_source_type,
          created_by,
          remote_source_info,
          local_asset_id,
          capture_time,
          location_data
        ) VALUES (
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?
        )
        ON CONFLICT(arena_id) DO NOTHING
        RETURNING *;`,
        [
          block.title || null,
          block.description || null,
          block.content,
          block.type,
          block.contentType || null,
          block.source || null,
          block.remoteSourceType || null,
          block.createdBy,
          block.remoteSourceInfo
            ? JSON.stringify(block.remoteSourceInfo)
            : null,
          block.localAssetId || null,
          block.captureTime || null,
          block.locationData ? JSON.stringify(block.locationData) : null,
        ],
      );

      insertId = insertedBlock?.id;
      blockCreated = Boolean(insertId);

      if (!insertId && block.remoteSourceInfo?.arenaId) {
        // means conflicted so find by arenaId
        const conflictResult = await transaction.getFirstAsync<{ id: number }>(
          `SELECT id FROM blocks WHERE arena_id = ?;`,
          [block.remoteSourceInfo.arenaId.toString()],
        );
        insertId = conflictResult?.id;
      }

      if (connections?.length && insertId) {
        // Create all connections within the same transaction
        for (const connection of connections) {
          await transaction.runAsync(
            `INSERT INTO connections (
              block_id,
              collection_id,
              created_by,
              remote_created_at
            ) VALUES (?, ?, ?, ?);`,
            [
              insertId,
              connection.collectionId,
              block.createdBy,
              connection.remoteCreatedAt || null,
            ],
          );
        }
      }
    });

    if (!insertId) {
      throw new Error("Failed to create block - no ID returned");
    }

    return { blockId: insertId.toString(), created: blockCreated };
  };

  const deleteBlocksById = async (ids: string[], ignoreRemote?: boolean) => {
    const blocksToDelete = await db.getAllAsync(
      inParam(`SELECT * from blocks where id IN (?#)`, ids),
    );
    const blocks = blocksToDelete.map(mapDbBlockToBlock);
    return await deleteBlocks({ blocks, ignoreRemote });
  };

  const deleteBlocksBase = async ({
    blocks,
    ignoreRemote,
  }: {
    blocks: Block[];
    ignoreRemote?: boolean;
  }) => {
    const blockIds = blocks.map((block) => block.id);
    await db.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync(
        inParam(
          `UPDATE blocks SET deletion_timestamp = current_timestamp WHERE id IN (?#);`,
          blockIds,
        ),
      );

      if (!ignoreRemote) {
        void handleDeleteBlocksRemote(blocks);
      }
    });
  };
  const deleteBlocksMutation = useMutation({
    mutationFn: deleteBlocksBase,
    onSuccess: (_data, { blocks }) => {
      invalidateAllBlockFeeds(queryClient);
      for (const block of blocks) {
        queryClient.invalidateQueries({
          queryKey: ["blocks", { blockId: block.id }],
        });
        queryClient.invalidateQueries({
          queryKey: ["connections", { blockId: block.id }],
        });
      }
      queryClient.invalidateQueries({ queryKey: ["collections"] });
    },
  });
  const deleteBlocks = deleteBlocksMutation.mutateAsync;

  const handleDeleteBlocksRemote = async (blocks: Block[]) => {
    if (!isConnected) {
      return;
    }

    const localBlocks = blocks.filter(
      (block) => block.remoteSourceType === undefined,
    );

    await deleteBlocksInternal(localBlocks);

    const remoteBlocks = blocks.filter(
      (block) => block.remoteSourceType !== undefined,
    );

    const successfulDeletes = [];

    for (const block of remoteBlocks) {
      const connectionsForBlock = await getConnectionsForBlock(block.id, {
        filterRemoteOnly: true,
      });

      if (!connectionsForBlock.length) {
        successfulDeletes.push(block);
        continue;
      }

      switch (block.remoteSourceType) {
        case RemoteSourceType.Arena:
          if (!arenaAccessToken) {
            break;
          }
          const { arenaId: arenaBlockId } = block.remoteSourceInfo!;
          for (const connection of connectionsForBlock) {
            const { remoteSourceInfo } = connection;

            console.log(
              `removing block ${arenaBlockId} from channel ${
                remoteSourceInfo!.arenaId
              }`,
            );
            try {
              await removeBlockFromChannel({
                blockId: arenaBlockId,
                channelId: remoteSourceInfo!.arenaId,
                arenaToken: arenaAccessToken,
              });
              successfulDeletes.push(block);
            } catch (err) {
              logError(err);
            }
          }
      }
    }
    await deleteBlocksInternal(successfulDeletes);
  };

  const deleteBlocksInternal = async (blocks: Block[]) => {
    const blockIds = blocks.map((block) => block.id);
    await db.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync(
        inParam(`DELETE FROM blocks WHERE id IN (?#);`, blockIds),
      );

      void Promise.all(
        blocks
          .filter(
            (block) =>
              FileBlockTypes.includes(block.type) &&
              block.content.startsWith(PHOTOS_FOLDER),
          )
          .map(async (block) =>
            FileSystem.deleteAsync(
              FileSystem.documentDirectory + block.content,
            ),
          ),
      );

      await transaction.runAsync(
        inParam(`DELETE FROM connections where block_id IN (?#);`, blockIds),
      );
    });
  };

  // TODO: handle ignoreRemote here, probably need another column if want to support restoring recently deleted
  const deleteBlock = async (id: string, ignoreRemote?: boolean) => {
    await deleteBlocksById([id], ignoreRemote);
  };

  const deleteCollectionBase = async (id: string) => {
    await db.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync(
        `
        DELETE FROM collections WHERE id = ?;`,
        [id],
      );
      await transaction.runAsync(
        `
        DELETE FROM connections WHERE collection_id = ?;`,
        [id],
      );
    });
  };
  const deleteCollectionMutation = useMutation({
    mutationFn: deleteCollectionBase,
    onSuccess: (_res, collectionId) => {
      queryClient.invalidateQueries({ queryKey: ["collections"] });
      queryClient.invalidateQueries({
        queryKey: ["collection", { collectionId }],
      });
    },
  });
  const deleteCollection = deleteCollectionMutation.mutateAsync;

  const fullDeleteCollection = async (id: string) => {
    const collection = await getCollection(id);
    if (!collection) {
      return;
    }
    const blocks = await getCollectionItems(id, {
      whereClause: `num_connections = 1`,
    });

    await deleteBlocksInternal(blocks);
    await deleteCollection(id);
  };

  const getUnconnectedBlockCount = async (): Promise<number> => {
    const result = await db.getFirstAsync<{ count: number }>(`
            SELECT COUNT(*) as count FROM (
              SELECT blocks.id
              FROM blocks
              LEFT JOIN connections ON connections.block_id = blocks.id
              WHERE blocks.deletion_timestamp IS NULL
                AND blocks.remote_source_type IS NOT NULL
              GROUP BY blocks.id
              HAVING COUNT(connections.collection_id) = 0
            );`);
    return result?.count ?? 0;
  };

  const deleteUnconnectedBlocks = async (): Promise<number> => {
    const rows = await db.getAllAsync<{ id: number }>(`
            SELECT blocks.id
            FROM blocks
            LEFT JOIN connections ON connections.block_id = blocks.id
            WHERE blocks.deletion_timestamp IS NULL
              AND blocks.remote_source_type IS NOT NULL
            GROUP BY blocks.id
            HAVING COUNT(connections.collection_id) = 0;`);

    const blockIds = rows.map((row) => row.id.toString());
    if (blockIds.length === 0) {
      return 0;
    }

    await deleteBlocksById(blockIds, true);
    return blockIds.length;
  };

  const offloadCollectionBlocks = async (
    collectionId: string,
  ): Promise<{ offloadedCount: number; failedCount: number }> => {
    const blocks = await getCollectionItems(collectionId, { page: null });
    let offloadedCount = 0;
    let failedCount = 0;
    const offloadedBlockIds: string[] = [];

    for (const block of blocks) {
      // Skip blocks that are not remote-synced or don't have local files
      if (block.remoteSourceType !== RemoteSourceType.Arena) {
        continue;
      }
      if (!block.content.startsWith(PHOTOS_FOLDER)) {
        continue;
      }
      if (!block.remoteSourceInfo?.arenaId) {
        console.warn(`Block ${block.id} has remote source type but no arenaId`);
        continue;
      }

      try {
        // Fetch remote URL from Arena
        const arenaBlock = await getBlockArena(
          block.remoteSourceInfo.arenaId,
          arenaAccessToken,
        );

        // Extract the appropriate URL based on block type
        const remoteUrl =
          arenaBlock.attachment?.url ||
          arenaBlock.embed?.url ||
          arenaBlock.image?.display?.url ||
          arenaBlock.content;

        if (!remoteUrl) {
          console.warn(`No remote URL found for block ${block.id}`);
          failedCount++;
          continue;
        }

        // Update the block's content to the remote URL
        const oldContent = block.content;
        await db.runAsync(`UPDATE blocks SET content = ? WHERE id = ?;`, [
          remoteUrl,
          block.id,
        ]);

        // Delete the local file
        try {
          await FileSystem.deleteAsync(
            FileSystem.documentDirectory + oldContent,
          );
        } catch (fileErr) {
          console.warn(
            `Failed to delete local file for block ${block.id}:`,
            fileErr,
          );
        }

        offloadedCount++;
        offloadedBlockIds.push(block.id);
      } catch (err) {
        console.error(`Failed to offload block ${block.id}:`, err);
        failedCount++;
      }
    }

    // Invalidate queries to refresh the UI
    queryClient.invalidateQueries({
      queryKey: ["collection", { collectionId }],
    });
    invalidateBlockFeeds(queryClient, collectionId);
    for (const blockId of offloadedBlockIds) {
      queryClient.invalidateQueries({ queryKey: ["blocks", { blockId }] });
    }

    return { offloadedCount, failedCount };
  };

  const mergeCollections = async ({
    sourceId,
    targetId,
  }: {
    sourceId: string;
    targetId: string;
  }): Promise<{ mergedCount: number; skippedDuplicates: number }> => {
    // Get all connections from the source collection
    const sourceConnections = await db.getAllAsync<any>(
      `SELECT * FROM connections WHERE collection_id = ?;`,
      [sourceId],
    );

    // Get existing block IDs in target to detect duplicates
    const targetBlocks = await db.getAllAsync<{ block_id: number }>(
      `SELECT block_id FROM connections WHERE collection_id = ?;`,
      [targetId],
    );
    const targetBlockIds = new Set(targetBlocks.map((row) => row.block_id));

    let mergedCount = 0;
    let skippedDuplicates = 0;

    // Insert connections that don't already exist in target and
    // delete the source collection in a single transaction to avoid
    // partially-merged state if the app is interrupted.
    await db.withExclusiveTransactionAsync(async (transaction) => {
      // Insert connections that don't already exist in target
      for (const conn of sourceConnections) {
        if (targetBlockIds.has(conn.block_id)) {
          skippedDuplicates++;
          continue;
        }

        await transaction.runAsync(
          `INSERT INTO connections (block_id, collection_id, created_timestamp, created_by, remote_created_at)
           VALUES (?, ?, ?, ?, ?);`,
          [
            conn.block_id,
            targetId,
            conn.created_timestamp,
            conn.created_by,
            conn.remote_created_at,
          ],
        );
        mergedCount++;
      }

      // Delete the source collection and its connections atomically
      await transaction.runAsync(
        `DELETE FROM connections WHERE collection_id = ?;`,
        [sourceId],
      );
      await transaction.runAsync(`DELETE FROM collections WHERE id = ?;`, [
        sourceId,
      ]);
    });
    // Invalidate queries
    queryClient.invalidateQueries({ queryKey: ["collections"] });
    queryClient.invalidateQueries({
      queryKey: ["collection", { collectionId: targetId }],
    });

    return { mergedCount, skippedDuplicates };
  };

  const createCollectionBase = async (collection: CollectionInsertInfo) => {
    const result = await db.runAsync(
      `
        INSERT INTO collections (
            title,
            description,
            created_by,
            remote_source_type,
            remote_source_info
        ) VALUES (
            ?,
            ?,
            ?,
            ?,
            ?
        );`,
      [
        collection.title,
        collection.description || null,
        collection.createdBy,
        collection.remoteSourceType || null,
        collection.remoteSourceInfo
          ? JSON.stringify(collection.remoteSourceInfo)
          : null,
      ],
    );

    const collectionId = result.lastInsertRowId.toString();
    maybeAutoLinkNewCollection(collectionId, collection);
    return collectionId;
  };

  // Mirrors "Link to Are.na" for brand-new collections when the setting is on.
  // Runs in the background so local creation never waits on (or fails with) the network.
  function maybeAutoLinkNewCollection(
    collectionId: string,
    collection: CollectionInsertInfo,
  ) {
    if (
      !arenaAccessToken ||
      !shouldAutoLinkNewCollection({
        enabled: getAppSetting(AppSettingType.AutoSyncNewCollectionsToArena),
        arenaAccessToken,
        remoteSourceType: collection.remoteSourceType,
      })
    ) {
      return;
    }
    const deps = getArenaAutoLinkDeps(arenaAccessToken);
    if (!isConnected) {
      // Picked up by trySyncPendingArenaBlocks once back online.
      queuePendingArenaAutoLink(deps.store, collectionId);
      return;
    }
    void autoLinkNewCollection(
      { collectionId, title: collection.title },
      deps,
    ).then((linked) => {
      if (linked) {
        // Sync any blocks added to the collection before the link landed.
        void debouncedTriggerBlockSync();
      }
    });
  }

  const createCollectionMutation = useMutation({
    mutationFn: createCollectionBase,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["collections"] });
    },
  });
  const createCollection = createCollectionMutation.mutateAsync;

  const SelectBlockSql = `WITH block_connections AS (
            SELECT    connections.block_id,
                      MIN(connections.remote_connected_at_datetime) AS remote_connected_at,
                      MAX(connections.created_timestamp) AS last_connected_at,
                      COUNT(connections.collection_id) as num_connections,
                      json_group_array(connections.collection_id) as collection_ids
            FROM      connections
            GROUP BY  1
          )
          SELECT    blocks.*,
                    block_connections.collection_ids as collection_ids,
                    COALESCE(block_connections.num_connections, 0) as num_connections,
                    block_connections.remote_connected_at as remote_connected_at
          FROM      blocks
          LEFT JOIN block_connections ON block_connections.block_id = blocks.id`; // coalesce to get around it being null..
  const SelectBlocksSql = ({
    page = 0,
    // TODO:
    whereClause,
    sortType = SortType.Created,
    seed,
    search,
  }: GetBlocksOptions = {}) => {
    const { clause, params } = getBlockSearchFilter(search);
    return {
      params,
      sql: `${SelectBlockSql}
    WHERE deletion_timestamp IS NULL${
      whereClause ? ` AND ${whereClause}` : ""
    }${clause}
    ${getBlockSortClause(
      sortType,
      {
        remoteConnectedAt: "block_connections.remote_connected_at",
        connectedAt: "NULL",
        lastConnectedAt: "block_connections.last_connected_at",
      },
      { seed },
    )}
    ${
      page === null
        ? ""
        : `LIMIT ${BlockSelectLimit} OFFSET ${page * BlockSelectLimit}`
    };`,
    };
  };

  async function getBlocks({
    page = 0,
    whereClause,
    sortType = SortType.Created,
    seed,
    search,
  }: GetBlocksOptions = {}): Promise<Block[]> {
    const { sql, params } = SelectBlocksSql({
      page,
      sortType,
      seed,
      whereClause,
      search,
    });
    const rows = await db.getAllAsync<any>(sql, params);
    try {
      return rows.map((block) => mapDbBlockToBlock(block));
    } catch (err) {
      console.log("error", err);
      throw err;
    }
  }

  const SelectCollectionInfoSql = (
    whereClause?: string,
  ) => `WITH block_connections AS (
              SELECT      id, 
                          content, 
                          collection_id, 
                          connections.created_timestamp as created_timestamp from blocks 
              LEFT JOIN   connections ON connections.block_id = blocks.id AND blocks.content != ''
              WHERE       blocks.type IN ('${BlockType.Image}', '${
                BlockType.Link
              }') AND blocks.deletion_timestamp IS NULL
          ),
          annotated_collections AS (SELECT DISTINCT
              collections.id,
              collections.title,
              collections.description,
              COALESCE(collections.thumbnail, FIRST_VALUE(block_connections.content) OVER (
                PARTITION BY collection_id
                ORDER BY block_connections.created_timestamp DESC
              )) as thumbnail,
              collections.remote_source_type,
              collections.remote_source_info,
              collections.created_timestamp,
              collections.updated_timestamp,
              collections.created_by
            FROM collections
            LEFT JOIN block_connections ON block_connections.collection_id = collections.id
            ${whereClause ? `WHERE ${whereClause}` : ""}
          )
          SELECT 
              annotated_collections.id,
              annotated_collections.title,
              annotated_collections.description,
              annotated_collections.thumbnail,
              annotated_collections.remote_source_type,
              annotated_collections.remote_source_info,
              annotated_collections.created_timestamp,
              annotated_collections.updated_timestamp,
              annotated_collections.created_by,
              MAX(connections.created_timestamp) as last_connected_at,
              COUNT(connections.block_id) as num_blocks
          FROM      annotated_collections
          LEFT JOIN connections ON annotated_collections.id = connections.collection_id
          GROUP BY 1,2,3,4,5,6,7`;

  const SelectCollectionsSortTypeToClause = (
    sortType: SortType,
    { seed }: { seed?: number } = {},
  ) => {
    ensure(
      sortType !== SortType.Random || seed !== undefined,
      "Random sort requires a seed",
    );
    switch (sortType) {
      case SortType.Created:
        return "ORDER BY  MAX(COALESCE(MAX(connections.created_timestamp), annotated_collections.updated_timestamp), annotated_collections.updated_timestamp) DESC";
      case SortType.RemoteCreated:
      case SortType.Random:
        // TODO: lol this doesn't work bc sin isn't supported on ios..need to wait until expo supports custom sqlite extensions
        // return `ORDER BY  SIN(annotated_collections.id + ${seed})`;
        return ``;
    }
  };
  const SelectCollectionsSql = ({
    page = 0,
    whereClause,
    sortType = SortType.Created,
    seed,
    search,
  }: GetCollectionsOptions = {}) => {
    let whereConditions = [];
    if (whereClause) {
      whereConditions.push(whereClause);
    }
    if (search) {
      const escapedSearch = getEscapedSearchString(search);
      whereConditions.push(
        `(collections.title LIKE ${escapedSearch} OR collections.description LIKE ${escapedSearch})`,
      );
    }
    const compositeWhereClause = whereConditions.join(" AND ");

    return `
          ${SelectCollectionInfoSql(compositeWhereClause)}
          ${SelectCollectionsSortTypeToClause(sortType, { seed })}
          ${
            page === null
              ? ""
              : `LIMIT ${CollectionSelectLimit} OFFSET ${
                  page * CollectionSelectLimit
                }`
          };`;
  };

  async function getCollections({
    page,
    whereClause,
    sortType,
    seed,
    search,
  }: GetCollectionsOptions = {}): Promise<Collection[]> {
    try {
      const rows = await db.getAllAsync<any>(
        `${SelectCollectionsSql({
          page,
          whereClause,
          sortType,
          seed,
          search,
        })};`,
      );

      return rows.map((collection) => {
        return mapDbCollectionToCollection(collection);
      });
    } catch (err) {
      throw err;
    }
  }

  // TODO: genericize
  async function getArenaCollectionIds(
    remoteSourceType?: RemoteSourceType,
  ): Promise<Set<string>> {
    const rows = await db.getAllAsync<{ arena_id: string }>(
      !remoteSourceType
        ? `SELECT arena_id
                    FROM collections 
                    WHERE collections.remote_source_type IS NOT NULL AND collections.arena_id IS NOT NULL;`
        : `SELECT arena_id
                    FROM collections
                    WHERE collections.remote_source_type = ? AND collections.arena_id IS NOT NULL;`,
      remoteSourceType ? [remoteSourceType] : [],
    );
    return new Set(rows.map((collection) => collection.arena_id.toString()));
  }

  async function fetchBlock(blockId: string): Promise<Block> {
    const result = await db.getFirstAsync<any>(
      `${SelectBlockSql}
          WHERE     blocks.id = ? AND blocks.deletion_timestamp IS NULL;`,
      [blockId.toString()],
    );

    if (!result) {
      throw Error(`Block ${blockId} not found!`);
    }

    return mapDbBlockToBlock(result);
  }

  async function fetchCollection(collectionId: string): Promise<Collection> {
    const result = await db.getFirstAsync<any>(
      `SELECT * FROM ( ${SelectCollectionInfoSql()} ) AS collections
          WHERE     collections.id = ?;`,
      [collectionId],
    );

    if (!result) {
      throw Error(`Collection ${collectionId} not found!`);
    }

    return mapDbCollectionToCollection(result);
  }

  async function getCollection(collectionId: string) {
    return await fetchCollection(collectionId);
  }

  async function getBlock(blockId: string) {
    return await fetchBlock(blockId);
  }

  async function handleBlockRemoteUpdate(block: Block) {
    const blockUpdates = getPendingBlockUpdates();
    const updates = blockUpdates[block.id];
    let arenaBlock;

    if (!block.remoteSourceInfo) {
      removePendingBlockUpdate(block.id);
      return;
    }

    const { arenaId: arenaBlockId } = block.remoteSourceInfo;
    try {
      arenaBlock = await getArenaBlock(arenaBlockId, arenaAccessToken);
    } catch (err) {
      logError(err);
      if (
        typeof err === "string" &&
        (err.includes("404") || err.includes("401"))
      ) {
        removePendingBlockUpdate(block.id);
      }
    }

    if (arenaBlock) {
      try {
        const updated_at = new Date(arenaBlock.updated_at);
        // if updated timestamp > remoteupdated timestamp, then record it
        const remoteUpdates = [];
        const localUpdates = [];
        // ONLY TITLE AND DESCRIPTION ELIGIBLE
        const EligibleKeys = ["title", "description"] as const;
        for (const key of EligibleKeys) {
          if (key in updates) {
            const updatedTime = updates[key];
            if (updatedTime && updatedTime > updated_at.getTime()) {
              remoteUpdates.push([key, block[key]]);
            }
          }

          if (
            arenaBlock[key] &&
            arenaBlock[key] !== block[key] &&
            updated_at.getTime() > block.updatedAt.getTime()
          ) {
            localUpdates.push([key, arenaBlock[key]]);
          }
        }

        if (remoteUpdates.length > 0) {
          console.log("UPDATING REMOTE", remoteUpdates);
          await updateArenaBlock({
            blockId: arenaBlockId,
            arenaToken: arenaAccessToken,
            ...Object.fromEntries(remoteUpdates),
          });
        }

        if (localUpdates.length > 0) {
          console.log("UPDATING LOCAL", localUpdates);
          await updateBlock({
            blockId: block.id,
            editInfo: Object.fromEntries(localUpdates),
            ignoreRemoteUpdate: true,
          });
        }
        removePendingBlockUpdate(block.id);
      } catch (err) {
        if (typeof err === "string" && err.includes("401")) {
          // If unauthorized, remove the pending update
          removePendingBlockUpdate(block.id);
        }
        logError(err);
      }
    }
  }

  async function handleCollectionRemoteUpdate(collection: Collection) {
    const collectionUpdates = getPendingCollectionUpdates();
    const updates = collectionUpdates[collection.id];

    if (!collection.remoteSourceType || !collection.remoteSourceInfo) {
      removePendingCollectionUpdate(collection.id);
      return;
    }

    switch (collection.remoteSourceType) {
      case RemoteSourceType.Arena: {
        const { arenaId: arenaCollectionId } = collection.remoteSourceInfo;
        let arenaCollection;
        try {
          arenaCollection = await getChannelInfo(
            arenaCollectionId,
            arenaAccessToken,
          );
        } catch (err) {
          logError(err);
          if (
            typeof err === "string" &&
            (err.includes("404") || err.includes("401"))
          ) {
            removePendingCollectionUpdate(collection.id);
          }
          return;
        }

        if (arenaCollection) {
          try {
            const updated_at = new Date(arenaCollection.updated_at);
            // if updated timestamp > remoteupdated timestamp, then record it
            const remoteUpdates = [];
            const localUpdates = [];
            // ONLY TITLE ELIGIBLE
            const EligibleKeys = ["title"] as const;
            for (const key of EligibleKeys) {
              if (key in updates) {
                const updatedTime = updates[key];
                if (updatedTime && updatedTime > updated_at.getTime()) {
                  remoteUpdates.push([key, collection[key]]);
                }
              }

              if (
                arenaCollection[key] &&
                arenaCollection[key] !== collection[key] &&
                updated_at.getTime() > collection.updatedAt.getTime()
              ) {
                localUpdates.push([key, arenaCollection[key]]);
              }
            }

            if (remoteUpdates.length > 0) {
              console.log("[CHANNEL] UPDATING REMOTE", remoteUpdates);
              await updateArenaChannel({
                channelId: arenaCollectionId,
                arenaToken: arenaAccessToken,
                ...Object.fromEntries(remoteUpdates),
              });
            }

            if (localUpdates.length > 0) {
              console.log("[CHANNEL] UPDATING LOCAL", localUpdates);
              await updateCollection({
                collectionId: collection.id,
                editInfo: Object.fromEntries(localUpdates),
                ignoreRemoteUpdate: true,
              });
            }
            removePendingCollectionUpdate(collection.id);
          } catch (err) {
            if (typeof err === "string" && err.includes("401")) {
              // If unauthorized, remove the pending update
              removePendingCollectionUpdate(collection.id);
            }
            logError(err);
          }
        }
        return;
      }
      default:
        ensureUnreachable(collection.remoteSourceType);
    }
  }

  async function updateBlockBase({
    blockId,
    editInfo,
    ignoreRemoteUpdate,
  }: {
    blockId: string;
    editInfo: BlockEditInfo;
    ignoreRemoteUpdate?: boolean;
  }): Promise<Block | undefined> {
    if (Object.keys(editInfo).length === 0) {
      return;
    }

    const entriesToEdit = Object.entries(editInfo);
    await db.runAsync(
      `
            UPDATE blocks SET 
            ${entriesToEdit
              .map(([key]) => `${camelCaseToSnakeCase(key)} = ?`)
              .join(", ")},
              updated_timestamp = CURRENT_TIMESTAMP
            WHERE id = ?;`,
      [
        ...entriesToEdit.map(([key, value]) => mapEditValueToSql(key, value)),
        blockId,
      ],
    );

    const newBlock = await getBlock(blockId);
    if (!ignoreRemoteUpdate) {
      recordPendingBlockUpdate(
        blockId,
        Object.keys(editInfo) as (keyof Block)[],
      );
      void handleBlockRemoteUpdate(newBlock);
    }
    return newBlock;
  }

  const updateBlockMutation = useMutation({
    mutationFn: updateBlockBase,
    onSuccess: (_data, { blockId }) => {
      invalidateAllBlockFeeds(queryClient);
      queryClient.invalidateQueries({ queryKey: ["blocks", { blockId }] });
    },
  });
  const updateBlock = updateBlockMutation.mutateAsync;

  async function getCollectionItems(
    collectionId: string,
    {
      whereClause,
      page = 0,
      sortType = SortType.RemoteCreated,
      seed,
    }: GetBlocksOptions = {},
  ): Promise<CollectionBlock[]> {
    const rows = await db.getAllAsync<any>(
      // TODO: collapse this with the SelectBlocks, just with additional select and add whereClause as param
      `
            WITH block_connections AS (
              SELECT    block_id,
                        json_group_array(connections.collection_id) as collection_ids,
                        MAX(connections.created_timestamp) as last_connected_at,
                        COUNT(collection_id) as num_connections
              FROM      connections
              GROUP BY  1
            )
            SELECT      blocks.*,
                        block_connections.collection_ids as collection_ids,
                        connections.remote_created_at as remote_connected_at,
                        connections.created_timestamp as connected_at,
                        connections.created_by as connected_by,
                        COALESCE(block_connections.num_connections, 0) as num_connections
            FROM        blocks
            INNER JOIN  connections ON blocks.id = connections.block_id
            LEFT JOIN   block_connections ON blocks.id = block_connections.block_id
            WHERE       deletion_timestamp IS NULL AND connections.collection_id = ?${
              whereClause ? ` AND ${whereClause}` : ""
            }
            ${getBlockSortClause(
              sortType,
              {
                remoteConnectedAt: "connections.remote_connected_at_datetime",
                connectedAt: "connections.created_timestamp",
                lastConnectedAt: "block_connections.last_connected_at",
              },
              {
                seed,
              },
            )}
            ${
              page === null
                ? ""
                : `LIMIT ${BlockSelectLimit} OFFSET ${page * BlockSelectLimit}`
            };`,
      [collectionId],
    );

    // TODO: types
    return rows.map((block) => mapDbBlockToBlock(block) as CollectionBlock);
  }

  async function updateCollectionBase({
    collectionId,
    editInfo,
    ignoreRemoteUpdate,
    noInvalidation,
  }: {
    collectionId: string;
    editInfo: CollectionEditInfo;
    ignoreRemoteUpdate?: boolean;
    noInvalidation?: boolean;
  }): Promise<Collection | undefined> {
    if (Object.keys(editInfo).length === 0) {
      return;
    }

    const entriesToEdit = Object.entries(editInfo);
    await db.runAsync(
      `
            UPDATE collections SET 
            ${entriesToEdit
              .map(([key]) => `${camelCaseToSnakeCase(key)} = ?`)
              .join(", ")},
              updated_timestamp = CURRENT_TIMESTAMP
            WHERE id = ?;`,
      [
        ...entriesToEdit.map(([key, value]) => mapEditValueToSql(key, value)),
        collectionId,
      ],
    );
    const newCollection = await getCollection(collectionId);
    if (!ignoreRemoteUpdate) {
      recordPendingCollectionUpdate(
        collectionId,
        Object.keys(editInfo) as (keyof Collection)[],
      );
      void handleCollectionRemoteUpdate(newCollection);
    }
    return newCollection;
  }

  const updateCollectionMutation = useMutation({
    mutationFn: updateCollectionBase,
    onSuccess: (newCollection, { collectionId, noInvalidation }) => {
      if (noInvalidation) {
        return;
      }
      queryClient.invalidateQueries({
        queryKey: ["collection", { collectionId }],
      });
      if (!newCollection) {
        return;
      }
      queryClient.setQueryData(["collections"], (old) => {
        if (!old) {
          return old;
        }
        if (!Array.isArray(old)) return old;

        return old.map((collection) => {
          if (collection.id === collectionId) {
            return newCollection;
          }
          return collection;
        });
      });
    },
  });
  const updateCollection = updateCollectionMutation.mutateAsync;

  function getArenaAutoLinkDeps(accessToken: string): ArenaAutoLinkDeps {
    return {
      accessToken,
      store: { get: getPendingArenaAutoLinks, set: setPendingArenaAutoLinks },
      inFlight: arenaAutoLinksInFlight.current,
      // Uses the channel defaults from "Link to Are.na" (private visibility).
      createChannel,
      linkCollection: (collectionId, remoteSourceInfo) =>
        updateCollection({
          collectionId,
          editInfo: {
            remoteSourceType: RemoteSourceType.Arena,
            remoteSourceInfo,
          },
          // The channel was just created from this collection's title, so
          // there is nothing to send back to Are.na.
          ignoreRemoteUpdate: true,
        }),
      onError: logError,
    };
  }

  // NOTE: this deliberately does not update remote sources because that is always handled
  // in the create block calls preceding this.
  async function addConnectionsToCollection({
    collectionId,
    blockConnections,
  }: {
    collectionId: string;
    blockConnections: InsertBlockConnection[];
  }) {
    await upsertConnections(
      blockConnections.map((c) => ({ ...c, collectionId })),
    );

    const collectionAddedTo = await getCollection(collectionId);
    if (
      !collectionAddedTo?.remoteSourceType ||
      !collectionAddedTo?.remoteSourceInfo ||
      !hasPendingArenaConnections(blockConnections)
    ) {
      return;
    }
    void debouncedTriggerBlockSync();
  }

  // TODO: change this to return Connection type
  async function getPendingArenaConnections(): Promise<any[]> {
    return db.getAllAsync<any>(
      // TODO: this query should be just arena when supporting other providers
      `
          WITH block_connections AS (
                  SELECT    connections.block_id as block_id,
                            json_group_array(collections.id) as collection_ids,
                            json_group_array(collections.remote_source_type) as collection_remote_source_types,
                            json_group_array(collections.remote_source_info) as collection_remote_source_infos
                FROM        connections
                LEFT JOIN   collections ON connections.collection_id = collections.id 
                WHERE       collections.remote_source_type IS NOT NULL AND
                            collections.remote_source_info IS NOT NULL AND
                            connections.remote_created_at IS NULL
                GROUP BY    connections.block_id
          )
          SELECT      blocks.*, 
                      block_connections.collection_ids as collection_ids,
                      block_connections.collection_remote_source_types as collection_remote_source_types,
                      block_connections.collection_remote_source_infos as collection_remote_source_infos
          FROM        block_connections
          INNER JOIN  blocks ON blocks.id = block_connections.block_id;`,
    );
  }
  async function getPendingArenaBlocksToUpdate(): Promise<Block[]> {
    const blocksToUpdate = getPendingBlockUpdates();
    if (!Object.keys(blocksToUpdate).length) {
      return [];
    }

    const rows = await db.getAllAsync<any>(
      // TODO: this query should be just arena when supporting other providers
      inParam(
        `SELECT  blocks.id, blocks.title, blocks.description, blocks.remote_source_type, blocks.remote_source_info, blocks.updated_timestamp
            FROM        blocks
            WHERE       blocks.id IN (?#) AND
                        blocks.deletion_timestamp IS NULL;`,
        Object.keys(blocksToUpdate),
      ),
    );
    return rows.map(mapDbBlockToBlock);
  }
  async function getPendingArenaCollectionsToUpdate(): Promise<Collection[]> {
    const collectionsToUpdate = getPendingCollectionUpdates();
    if (!Object.keys(collectionsToUpdate).length) {
      return [];
    }

    const rows = await db.getAllAsync<any>(
      // TODO: this query should be just arena when supporting other providers
      inParam(
        `SELECT  collections.id, collections.title, collections.description, collections.remote_source_type, collections.remote_source_info, collections.updated_timestamp
            FROM        collections
            WHERE       collections.id IN (?#);`,
        Object.keys(collectionsToUpdate),
      ),
    );
    return rows.map(mapDbCollectionToCollection);
  }
  async function getPendingArenaBlocksToDelete(): Promise<Block[]> {
    const rows = await db.getAllAsync<any>(
      // TODO: this query should be just arena when supporting other providers
      `SELECT  blocks.*
            FROM        blocks
            WHERE       blocks.remote_source_type IS NOT NULL AND
                        blocks.remote_source_info IS NOT NULL AND
                        blocks.deletion_timestamp IS NOT NULL;`,
    );
    return rows.map(mapDbBlockToBlock);
  }
  async function getArenaCollections(): Promise<any[]> {
    return db.getAllAsync<any>(
      // TODO: this query should be just arena when supporting other providers
      `SELECT  *
            FROM        collections
            WHERE       collections.remote_source_type IS NOT NULL AND
                        collections.remote_source_info IS NOT NULL;`,
    );
  }

  async function syncWithArena() {
    try {
      // Push all pending local blocks to Arena FIRST and wait for completion.
      // Uses triggerBlockSync (not the debounced version) so we actually await
      // the sync finishing before pulling. This prevents the race where we pull
      // blocks from Arena that we just pushed but haven't saved the arena_id
      // for locally, causing duplicates.
      await triggerBlockSync();
      const { lastSyncedAt } = await getLastSyncedRemoteInfo();
      // if passed 6 hours, sync again
      if (
        !lastSyncedAt ||
        new Date().getTime() >
          new Date(lastSyncedAt).getTime() + 1000 * 60 * 60 * 6
      ) {
        await trySyncNewArenaBlocks();
      }
    } catch (err) {
      logError(err);
    }
  }

  async function trySyncNewArenaBlocks() {
    if (!arenaAccessToken) {
      return;
    }

    // return early if no internet
    if (!isConnected) {
      return;
    }

    const result = await new Promise<Awaited<ReturnType<typeof runArenaPull>>>(
      (resolve, reject) => {
        InteractionManager.runAfterInteractions(async () => {
          try {
            resolve(
              await runArenaPull({
                accessToken: arenaAccessToken,
                client: arenaPullClient,
                store: createArenaPullStore(db),
                state: createArenaPullState(),
              }),
            );
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    if (
      result.itemsAdded > 0 ||
      result.connectionsChanged > 0 ||
      result.collectionsUpdated > 0
    ) {
      queryClient.invalidateQueries({ queryKey: ["collections"] });
      invalidateAllBlockFeeds(queryClient);
      queryClient.invalidateQueries({ queryKey: ["connections"] });
    }
    for (const failure of result.collectionErrors) {
      logError(
        new Error(
          `Are.na collection ${failure.collectionId}: ${failure.error}`,
        ),
      );
    }
  }

  async function trySyncPendingArenaBlocks() {
    if (!arenaAccessToken) {
      return;
    }

    // return early if no internet
    if (!isConnected) {
      return;
    }

    // Phase 0: Create channels for new collections whose auto-link failed or
    // happened offline, so their pending blocks are synced in phase 1.
    if (getAppSetting(AppSettingType.AutoSyncNewCollectionsToArena)) {
      try {
        await retryPendingArenaAutoLinks({
          ...getArenaAutoLinkDeps(arenaAccessToken),
          getCollection,
        });
      } catch (err) {
        logError(err);
      }
    }

    // Phase 1: Sync pending block creates.
    // Each phase is wrapped in a Promise around InteractionManager so that
    // the function properly awaits completion. Previously these were all
    // fire-and-forget, meaning isSyncingRef was cleared before the actual
    // work finished, allowing concurrent syncs and causing the race condition.
    await new Promise<void>((resolve) => {
      InteractionManager.runAfterInteractions(async () => {
        try {
          const rows = await getPendingArenaConnections();

          if (!rows.length) {
            return;
          }

          // @ts-ignore
          const connectionsToSync: BlockWithCollectionInfo[] = rows
            .map((block) => {
              try {
                const blockMappedToCamelCase =
                  mapSnakeCaseToCamelCaseProperties(block);
                const mappedBlock = mapDbBlockToBlock(block);

                let collectionRemoteSourceInfos: RemoteSourceInfo[] | null =
                  null;
                if (blockMappedToCamelCase.collectionRemoteSourceInfos) {
                  const parsed = JSON.parse(
                    blockMappedToCamelCase.collectionRemoteSourceInfos,
                  );
                  // json_group_array may return items as JSON objects (not
                  // double-quoted strings) depending on SQLite version, so
                  // handle both cases.
                  collectionRemoteSourceInfos = parsed.map((info: any) =>
                    typeof info === "string"
                      ? (JSON.parse(info) as RemoteSourceInfo)
                      : (info as RemoteSourceInfo),
                  );
                }

                return {
                  ...blockMappedToCamelCase,
                  ...mappedBlock,
                  collectionRemoteSourceTypes:
                    blockMappedToCamelCase.collectionRemoteSourceTypes as RemoteSourceType[],
                  collectionRemoteSourceInfos,
                } as BlockWithCollectionInfo;
              } catch (err) {
                logError(
                  `[Arena Sync] Failed to parse pending block row id=${block.id}: ${err}`,
                );
                return null;
              }
            })
            .filter(
              (b): b is BlockWithCollectionInfo =>
                b !== null && !queuedBlocksToSync.current.has(b.id),
            );

          connectionsToSync.forEach((c) =>
            queuedBlocksToSync.current.add(c.id),
          );

          try {
            console.log(
              `Syncing ${connectionsToSync.length} pending connections to arena`,
            );

            const succesfullySyncedConnections = [];

            for (const connToSync of connectionsToSync) {
              console.log("syncing", connToSync);
              const { collectionRemoteSourceInfos, collectionIds } = connToSync;
              const arenaCollectionInfo = collectionRemoteSourceInfos.map(
                (c, idx) => ({
                  channelId: c.arenaId,
                  collectionId: collectionIds[idx],
                }),
              );
              const newRemoteItem = await syncBlockToArena(
                connToSync,
                arenaCollectionInfo,
              );
              if (newRemoteItem) {
                succesfullySyncedConnections.push(connToSync);
              }
            }

            console.log(
              `Successfully synced ${succesfullySyncedConnections.map(
                (c) => `${c.id}-${c.collectionIds}`,
              )} to arena. Failed to sync ${
                connectionsToSync.length - succesfullySyncedConnections.length
              }`,
            );
          } catch (err) {
            logError(err);
          } finally {
            connectionsToSync.forEach((c) =>
              queuedBlocksToSync.current.delete(c.id),
            );
          }
        } finally {
          resolve();
        }
      });
    });

    // Phase 2: Sync pending block/collection updates.
    await new Promise<void>((resolve) => {
      InteractionManager.runAfterInteractions(async () => {
        try {
          const blocksToUpdate = await getPendingArenaBlocksToUpdate();
          console.log("[Arena Sync] Block Updates:", blocksToUpdate.length);
          for (const block of blocksToUpdate) {
            try {
              await handleBlockRemoteUpdate(block);
            } catch (err) {
              logError(err);
            }
          }
          const collectionsToUpdate =
            await getPendingArenaCollectionsToUpdate();
          console.log(
            "[Arena Sync] Collection Updates:",
            collectionsToUpdate.length,
          );
          for (const collection of collectionsToUpdate) {
            try {
              await handleCollectionRemoteUpdate(collection);
            } catch (err) {
              logError(err);
            }
          }
        } finally {
          resolve();
        }
      });
    });

    // Phase 3: Sync pending block deletes.
    await new Promise<void>((resolve) => {
      InteractionManager.runAfterInteractions(async () => {
        try {
          const blocksToDelete = await getPendingArenaBlocksToDelete();
          console.log("[Arena Sync] Block Deletes:", blocksToDelete.length);
          try {
            await handleDeleteBlocksRemote(blocksToDelete);
          } catch (err) {
            logError(err);
          }
        } finally {
          resolve();
        }
      });
    });
  }

  async function syncBlockToArena(
    block: Block,
    collectionInfos: ArenaCollectionInfo[],
  ): Promise<RawArenaBlock | undefined> {
    if (!arenaAccessToken) {
      return;
    }

    try {
      const channelIds = collectionInfos.map((c) => c.channelId);
      const { arenaBlock, connections } = await createBlockArena({
        channelIds,
        block,
        arenaToken: arenaAccessToken,
      });
      await saveArenaBlockSync({
        block,
        arenaBlock,
        connections,
        collectionInfos,
      });
      return arenaBlock;
    } catch (err) {
      if (
        isArenaNotFoundError(err) &&
        block.remoteSourceInfo?.arenaId &&
        (await isArenaBlockDeleted(block.remoteSourceInfo.arenaId))
      ) {
        await removePendingConnectionsForDeletedArenaBlock(
          block.id,
          collectionInfos,
        );
        return;
      }
      logError(err);
    }
  }

  async function isArenaBlockDeleted(arenaBlockId: string): Promise<boolean> {
    try {
      await getBlockArena(arenaBlockId, arenaAccessToken);
      return false;
    } catch (err) {
      if (isArenaNotFoundError(err)) {
        return true;
      }
      logError(err);
      return false;
    }
  }

  async function removePendingConnectionsForDeletedArenaBlock(
    blockId: string,
    collectionInfos: ArenaCollectionInfo[],
  ): Promise<void> {
    await db.withExclusiveTransactionAsync(async (transaction) => {
      for (const { collectionId } of collectionInfos) {
        await transaction.runAsync(
          `DELETE FROM connections
              WHERE block_id = ? AND collection_id = ? AND remote_created_at IS NULL;`,
          [blockId, collectionId],
        );
      }
    });
    queryClient.invalidateQueries({ queryKey: ["collections"] });
    queryClient.invalidateQueries({
      queryKey: ["connections", { blockId }],
    });
    queryClient.invalidateQueries({ queryKey: ["connections", "count"] });
    invalidateAllBlockFeeds(queryClient);
  }

  async function saveArenaBlockSync({
    block,
    arenaBlock,
    connections,
    collectionInfos,
  }: {
    block: Block;
    arenaBlock: RawArenaBlock;
    connections: Awaited<ReturnType<typeof createBlockArena>>["connections"];
    collectionInfos: ArenaCollectionInfo[];
  }): Promise<void> {
    const { id: newBlockId, image } = arenaBlock;
    const hasUpdatedImage =
      block.type === BlockType.Link &&
      image?.display.url &&
      image.display.url !== block.content;

    // Perform the block update and all connection upserts in a single atomic
    // transaction. Previously these were separate calls: first the
    // block's arena_id was saved, then each connection was upserted one by
    // one. If anything failed between steps (or a concurrent sync read the
    // DB between them), the block could end up uploaded to Arena without
    // the connection being marked as synced (remote_created_at still NULL),
    // causing re-upload on the next sync cycle and duplicate blocks.
    const statements: Array<{ sql: string; args: SQLite.SQLiteBindParams }> = [
      {
        sql: `UPDATE blocks SET remote_source_type = ?, remote_source_info = ?${
          hasUpdatedImage ? `, content = ?` : ""
        } WHERE id = ?;`,
        args: [
          RemoteSourceType.Arena,
          JSON.stringify({
            arenaId: newBlockId.toString(),
            arenaClass: "Block",
          } as RemoteSourceInfo),
          ...(hasUpdatedImage ? [image.display.url] : []),
          block.id,
        ],
      },
      ...collectionInfos.map((collectionInfo) => {
        const conn = connections[collectionInfo.channelId];
        return {
          sql: `INSERT INTO connections (block_id, collection_id, created_by, remote_created_at)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(block_id, collection_id) DO UPDATE SET remote_created_at = excluded.remote_created_at;`,
          args: [
            block.id,
            collectionInfo.collectionId,
            conn?.user?.slug
              ? getCreatedByForRemote(RemoteSourceType.Arena, conn.user.slug)
              : (currentUser?.id ?? "unknown"),
            conn?.connected_at ?? new Date().toISOString(),
          ],
        };
      }),
    ];
    await db.withExclusiveTransactionAsync(async (transaction) => {
      for (const statement of statements) {
        await transaction.runAsync(statement.sql, statement.args);
      }
    });

    queryClient.invalidateQueries({
      queryKey: ["blocks", { blockId: block.id }],
    });
    for (const collectionInfo of collectionInfos) {
      invalidateBlockFeeds(queryClient, collectionInfo.collectionId);
    }
    queryClient.invalidateQueries({
      queryKey: ["connections", { blockId: block.id }],
    });
    queryClient.invalidateQueries({ queryKey: ["connections", "count"] });
    queryClient.invalidateQueries({ queryKey: ["collections"] });
  }

  async function waitForArenaImageReplacement(
    blockId: string,
    initialBlock: RawArenaBlock,
    onProcessing: (attempt: number) => void,
  ): Promise<RawArenaBlock> {
    let arenaBlock = initialBlock;
    let lastFetchError: unknown;
    for (let attempt = 0; attempt < 45; attempt++) {
      onProcessing(attempt + 1);
      const state = getArenaImageReplacementState(arenaBlock);
      if (state === "available") {
        return arenaBlock;
      }
      if (state === "failed") {
        throw new Error(`Are.na replacement ${blockId} failed processing`);
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      try {
        arenaBlock = await getArenaBlock(blockId, arenaAccessToken);
        lastFetchError = undefined;
      } catch (err) {
        lastFetchError = err;
      }
    }
    throw new Error(
      `Timed out waiting for Are.na replacement ${blockId}${
        lastFetchError ? `: ${lastFetchError}` : ""
      }`,
    );
  }

  async function repairArenaUploadErrors(
    onProgress: ArenaUploadRepairProgressHandler,
  ): Promise<ArenaUploadRepairResult> {
    if (!arenaAccessToken) {
      throw new Error("Log in to Are.na before repairing upload errors");
    }
    if (!isConnected) {
      throw new Error("Connect to the internet before repairing upload errors");
    }

    const rows = await db.getAllAsync<any>(
      `SELECT DISTINCT blocks.*
                FROM blocks
                INNER JOIN connections ON connections.block_id = blocks.id
                INNER JOIN collections ON collections.id = connections.collection_id
                WHERE blocks.deletion_timestamp IS NULL
                  AND blocks.type = ?
                  AND blocks.remote_source_type = ?
                  AND blocks.remote_source_info IS NOT NULL
                  AND collections.remote_source_type = ?
                  AND collections.remote_source_info IS NOT NULL
                  AND connections.remote_created_at IS NOT NULL;`,
      [BlockType.Image, RemoteSourceType.Arena, RemoteSourceType.Arena],
    );

    const blocks = rows.map(mapDbBlockToBlock);
    const repairResult: ArenaUploadRepairResult = {
      scanned: blocks.length,
      found: 0,
      repaired: 0,
      errors: [],
    };

    onProgress({
      phase: "checking",
      current: 0,
      total: blocks.length,
      found: 0,
      repaired: 0,
    });

    for (const [index, block] of blocks.entries()) {
      const oldArenaBlockId = block.remoteSourceInfo?.arenaId;
      if (!oldArenaBlockId) {
        continue;
      }

      const progress = {
        current: index + 1,
        total: blocks.length,
        found: repairResult.found,
        repaired: repairResult.repaired,
        blockId: block.id,
      };
      onProgress({ phase: "checking", ...progress });

      try {
        const remoteBlock = await getArenaBlock(
          oldArenaBlockId,
          arenaAccessToken,
        );
        if (!isArenaUploadErrorBlock(remoteBlock)) {
          continue;
        }
        repairResult.found++;
        onProgress({
          phase: "uploading",
          ...progress,
          found: repairResult.found,
        });

        const localConnections = await getConnectionsForBlock(block.id, {
          filterRemoteOnly: true,
        });
        const collectionInfos =
          getArenaRecoveryCollectionInfos(localConnections);
        if (collectionInfos.length === 0) {
          throw new Error("No matching Are.na channel connections found");
        }
        const channelIds = Array.from(
          new Set(collectionInfos.map(({ channelId }) => channelId)),
        );

        const created = await createBlockArena({
          block: { ...block, remoteSourceInfo: undefined },
          channelIds,
          arenaToken: arenaAccessToken,
        });
        const newArenaBlockId = created.arenaBlock.id.toString();

        try {
          const availableBlock = await waitForArenaImageReplacement(
            newArenaBlockId,
            created.arenaBlock,
            (processingAttempt) =>
              onProgress({
                phase: "processing",
                ...progress,
                found: repairResult.found,
                processingAttempt,
              }),
          );
          await saveArenaBlockSync({
            block,
            arenaBlock: availableBlock,
            connections: created.connections,
            collectionInfos,
          });
        } catch (err) {
          for (const channelId of channelIds) {
            try {
              await removeBlockFromChannel({
                blockId: newArenaBlockId,
                channelId,
                arenaToken: arenaAccessToken,
              });
            } catch (cleanupError) {
              logError(cleanupError);
            }
          }
          throw err;
        }

        onProgress({
          phase: "cleaning",
          ...progress,
          found: repairResult.found,
        });
        let cleanupFailed = false;
        for (const channelId of channelIds) {
          try {
            await removeBlockFromChannel({
              blockId: oldArenaBlockId,
              channelId,
              arenaToken: arenaAccessToken,
            });
          } catch (err) {
            cleanupFailed = true;
            repairResult.errors.push(
              `Replaced local block ${block.id}, but could not remove malformed Are.na block ${oldArenaBlockId} from channel ${channelId}: ${err}`,
            );
          }
        }
        if (!cleanupFailed) {
          repairResult.repaired++;
        }
      } catch (err) {
        const message = `Failed to repair local block ${block.id} / Are.na block ${oldArenaBlockId}: ${err}`;
        repairResult.errors.push(message);
        logError(message);
      }
    }

    onProgress({
      phase: "complete",
      current: blocks.length,
      total: blocks.length,
      found: repairResult.found,
      repaired: repairResult.repaired,
    });
    return repairResult;
  }

  async function getLastRemoteItemForCollection(
    collectionId: string,
  ): Promise<(Block & { remoteConnectedAt: string }) | null> {
    const result = await db.getFirstAsync<any>(
      `SELECT  blocks.*,
                        connections.remote_created_at as remote_connected_at
            FROM        blocks
            INNER JOIN  connections ON connections.block_id = blocks.id AND connections.collection_id = ?
            LEFT JOIN   collections ON connections.collection_id = collections.id
            WHERE       collections.remote_source_type IS NOT NULL AND
                        collections.remote_source_info IS NOT NULL AND
                        connections.remote_created_at IS NOT NULL AND
                        blocks.deletion_timestamp IS NULL
            ORDER BY    blocks.created_timestamp DESC
            LIMIT       1`,
      [collectionId],
    );

    return result
      ? (mapDbBlockToBlock(result) as Block & { remoteConnectedAt: string })
      : null;
  }

  async function syncAllRemoteItems(collectionId: string) {
    const collection = await getCollection(collectionId);
    if (!collection.remoteSourceType || !collection.remoteSourceInfo) {
      return;
    }

    return syncNewRemoteItemsForCollection(collection, {
      ignoreLastSynced: true,
    });
  }

  async function syncNewRemoteItemsForCollection(
    collection: Collection,
    { ignoreLastSynced }: { ignoreLastSynced?: boolean } = {},
  ) {
    if (!collection.remoteSourceType || !collection.remoteSourceInfo) {
      return;
    }

    try {
      const {
        remoteSourceInfo,
        remoteSourceType,
        id: collectionId,
      } = collection;
      let itemsAdded = 0;
      let collectionUpdated = false;
      switch (remoteSourceType) {
        case RemoteSourceType.Arena:
          const { arenaId: channelId } = remoteSourceInfo;
          let lastSyncedInfo = null;
          if (!ignoreLastSynced) {
            lastSyncedInfo = await getLastSyncedInfoForChannel(channelId);
            if (!lastSyncedInfo) {
              const lastRemoteItem =
                await getLastRemoteItemForCollection(collectionId);
              if (lastRemoteItem?.remoteSourceInfo) {
                lastSyncedInfo = {
                  lastSyncedBlockCreatedAt: lastRemoteItem.remoteConnectedAt,
                  lastSyncedBlockId: lastRemoteItem.remoteSourceInfo.arenaId,
                  // TODO: this is wrong but i dont want to deal with types rn
                  lastSyncedAt: new Date().toISOString(),
                };
              }
            }
          }

          // TODO: a little ineficient bc this always fetches the 1st page of contents
          const channelInfo = await getChannelInfo(channelId, arenaAccessToken);
          console.log("Title:", channelInfo.title);
          console.log(channelInfo);
          if (channelInfo.title !== collection.title) {
            if (
              new Date(channelInfo.updated_at).getTime() >
              collection.updatedAt.getTime()
            ) {
              console.log(
                `Found different remote title, updating collection ${collectionId} title to ${channelInfo.title}`,
              );
              await updateCollection({
                collectionId,
                editInfo: { title: channelInfo.title },
              });
              collectionUpdated = true;
            }
          }

          const lastContents = await getChannelItems(channelId, {
            accessToken: arenaAccessToken,
            lastSyncedInfo,
          });
          // These get returned in descending order of connected, so reverse it
          lastContents.reverse();

          // Filter out blocks that Gather itself uploaded but hasn't linked
          // locally yet (the race condition). We detect these by checking if
          // the description starts with the Gather attribution AND the block's
          // arena_id doesn't already exist locally. If it does exist locally,
          // ON CONFLICT(arena_id) handles dedup, so we let those through.
          const existingArenaIds = new Set<string>();
          if (lastContents.length > 0) {
            const arenaIds = lastContents
              .map((b) => b.id?.toString())
              .filter(Boolean);
            if (arenaIds.length > 0) {
              const existingRows = await db.getAllAsync<{ arena_id: string }>(
                inParam(
                  `SELECT arena_id FROM blocks WHERE arena_id IN (?#) AND deletion_timestamp IS NULL`,
                  arenaIds,
                ),
              );
              existingRows.forEach((row) => existingArenaIds.add(row.arena_id));
            }
          }

          const filteredContents = lastContents.filter((block) => {
            const isGatherUploaded = block.description?.startsWith(
              GatherArenaAttribution,
            );
            const alreadyLinkedLocally = existingArenaIds.has(
              block.id?.toString(),
            );
            if (isGatherUploaded && !alreadyLinkedLocally) {
              logError(
                `[Arena Sync Guard] Skipping re-pull of Gather-uploaded block ` +
                  `arena_id=${block.id} title="${block.title}" ` +
                  `channel=${channelId} collection=${collectionId} ` +
                  `connected_at=${block.connected_at}`,
              );
              return false;
            }
            return true;
          });

          // TODO: handle deletions so pass in a list of blockIds that are in the collection already
          console.log(
            `Found ${lastContents.length} new items from remote` +
              (lastContents.length !== filteredContents.length
                ? ` (${lastContents.length - filteredContents.length} skipped as Gather-uploaded duplicates)`
                : "") +
              ` to add to ${collection.title}`,
          );
          if (filteredContents.length > 0) {
            console.log(
              "lastconnectedat",
              filteredContents[filteredContents.length - 1].connected_at,
            );
            const blockInfos = await createBlocks({
              blocksToInsert: rawArenaBlocksToBlockInsertInfo(filteredContents),
              collectionId,
            });
            itemsAdded = blockInfos.filter((b) => b.created).length;
          }
          // Always advance the sync cursor based on the original unfiltered
          // list, even if all items were filtered out. Otherwise filtered
          // (skipped) blocks would be re-fetched on every sync cycle.
          if (lastContents.length > 0) {
            await updateLastSyncedInfoForChannel(channelId, {
              lastSyncedAt: new Date().toISOString(),
              lastSyncedBlockCreatedAt:
                lastContents[lastContents.length - 1]?.connected_at,
              lastSyncedBlockId: lastContents[lastContents.length - 1]?.id,
            });
          }
          break;
        default:
          throw new Error(
            `Remote source type ${collection.remoteSourceType} not supported`,
          );
      }
      return {
        itemsAdded,
        collectionUpdated,
      };
    } catch (err) {
      logError(err);
    }
  }

  async function syncNewRemoteItems(collectionId: string) {
    const collection = await getCollection(collectionId);
    if (!collection.remoteSourceType || !collection.remoteSourceInfo) {
      return;
    }

    return syncNewRemoteItemsForCollection(collection);
  }

  async function addConnections({
    blockId,
    connections,
  }: Pick<ConnectionInsertInfo, "blockId"> & {
    connections: BlockConnectionInsertInfo[];
  }) {
    await upsertConnections(
      connections.map(({ collectionId, createdBy, remoteCreatedAt }) => ({
        collectionId,
        blockId,
        createdBy: createdBy || currentUser!.id,
        remoteCreatedAt,
      })),
    );
    InteractionManager.runAfterInteractions(async () => {
      await debouncedTriggerBlockSync();
    });
  }

  async function upsertConnectionsBase(connections: ConnectionInsertInfo[]) {
    await db.withExclusiveTransactionAsync(async (transaction) => {
      for (const {
        collectionId,
        blockId,
        remoteCreatedAt,
        createdBy,
      } of connections) {
        await transaction.runAsync(
          `INSERT INTO connections (block_id, collection_id, created_by, remote_created_at)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(block_id, collection_id) DO UPDATE SET remote_created_at = excluded.remote_created_at;`,
          [blockId, collectionId, createdBy, remoteCreatedAt || null],
        );
      }
    });
  }
  const upsertConnectionsMutation = useMutation({
    mutationFn: upsertConnectionsBase,
    onSuccess: (_data, connections) => {
      const collectionIds = connections.map((c) => c.collectionId);
      // TODO: change numConnectiosn to separate query to just invalidate that
      queryClient.invalidateQueries({ queryKey: ["collections"] });
      for (const collectionId of collectionIds) {
        invalidateBlockFeeds(queryClient, collectionId);
      }
      for (const { blockId } of connections) {
        queryClient.invalidateQueries({
          queryKey: ["connections", { blockId }],
        });
      }
      queryClient.invalidateQueries({ queryKey: ["connections", "count"] });
    },
    onMutate: async (connections) => {
      // Cancel any outgoing refetches
      // (so they don't overwrite our optimistic update)
      await queryClient.cancelQueries({
        queryKey: ["blocks", { type: "uncategorized" }],
      });

      // Snapshot the previous value
      const previousUncategorizedBlocks = queryClient.getQueryData([
        "blocks",
        { type: "uncategorized" },
      ]);

      // Optimistically update to the new value
      queryClient.setQueryData<Block[]>(
        ["blocks", { type: "uncategorized" }],
        (old) =>
          old?.filter((b) => !connections.map((c) => c.blockId).includes(b.id)),
      );

      // Return a context object with the snapshotted value
      return { previousUncategorizedBlocks };
    },
    onError: (_err, _data, context) => {
      queryClient.setQueryData(
        ["blocks", { type: "uncategorized" }],
        context?.previousUncategorizedBlocks,
      );
    },
  });
  const upsertConnections = upsertConnectionsMutation.mutateAsync;

  async function replaceConnections(blockId: string, collectionIds: string[]) {
    const removedConnections = await db.getAllAsync<{ collection_id: number }>(
      inParam(
        `SELECT collection_id FROM connections WHERE block_id = ? AND collection_id NOT IN (?#);`,
        collectionIds,
      ),
      [blockId],
    );

    const removedCollectionIds = removedConnections.map(
      (connection) => connection.collection_id,
    );
    const remoteCollectionsToRemoveConnection = await getCollections({
      page: null,
      whereClause: inParam(
        `collections.id IN (?#) AND collections.remote_source_type IS NOT NULL AND collections.remote_source_info IS NOT NULL`,
        removedCollectionIds,
      ),
    });

    await db.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync(
        inParam(
          `DELETE FROM connections WHERE block_id = ? AND collection_id NOT IN (?#);`,
          collectionIds,
        ),
        [blockId],
      );
      for (const collectionId of collectionIds) {
        await transaction.runAsync(
          `INSERT INTO connections (block_id, collection_id, created_by, remote_created_at)
           VALUES (?, ?, ?, NULL)
           ON CONFLICT(block_id, collection_id) DO UPDATE SET remote_created_at = excluded.remote_created_at;`,
          [blockId, collectionId, currentUser!.id],
        );
      }
    });

    queryClient.invalidateQueries({ queryKey: ["collections"] });
    for (const collectionId of collectionIds) {
      invalidateBlockFeeds(queryClient, collectionId);
    }
    queryClient.invalidateQueries({ queryKey: ["connections", { blockId }] });
    queryClient.invalidateQueries({ queryKey: ["connections", "count"] });
    InteractionManager.runAfterInteractions(async () => {
      await debouncedTriggerBlockSync();
    });

    // TODO: this is still kinda jank, need to do the same thing as with deleting a block.
    if (arenaAccessToken) {
      for (const collection of remoteCollectionsToRemoveConnection) {
        await removeBlockFromChannel({
          blockId,
          channelId: collection.remoteSourceInfo!.arenaId,
          arenaToken: arenaAccessToken,
        });
      }
    }
  }

  async function getConnectionsForBlock(
    blockId: string,
    { filterRemoteOnly }: { filterRemoteOnly?: boolean } = {},
  ): Promise<Connection[]> {
    const rows = await db.getAllAsync<any>(
      `SELECT  connections.*,
                        collections.title,
                        collections.remote_source_type,
                        collections.remote_source_info
                FROM connections 
                INNER JOIN collections ON connections.collection_id = collections.id
                WHERE block_id = ?${
                  filterRemoteOnly
                    ? ` AND collections.remote_source_type IS NOT NULL AND collections.remote_source_info IS NOT NULL AND connections.remote_created_at IS NOT NULL`
                    : ""
                };`,
      [blockId],
    );

    return rows.map((connection) => ({
      ...mapSnakeCaseToCamelCaseProperties(connection),
      blockId: connection.block_id.toString(),
      collectionId: connection.collection_id.toString(),
      createdTimestamp: convertDbTimestampToDate(connection.created_timestamp)!,
      remoteCreatedAt: connection.remote_created_at
        ? new Date(connection.remote_created_at)
        : undefined,
      collectionTitle: connection.title,
      remoteSourceInfo: JSON.parse(connection.remote_source_info),
    }));
  }

  const [shareIntent, setShareIntent] = useState<ShareIntent | null>(null);

  async function tryImportArenaChannel(
    arenaChannel: string | ArenaChannelInfo,
    selectedCollection?: string,
  ): Promise<ArenaImportInfo> {
    console.log(`importing ${JSON.stringify(arenaChannel)}`);
    const {
      title,
      id,
      slug: channelSlug,
      contents,
      owner: user,
      created_at,
    } = typeof arenaChannel === "string"
      ? await getChannelInfoFromUrl(arenaChannel, arenaAccessToken)
      : arenaChannel;
    let collectionId = selectedCollection;
    const channelId = id.toString();
    if (!collectionId) {
      collectionId = await createCollection({
        title,
        createdBy: getCreatedByForRemote(RemoteSourceType.Arena, user.slug),
        remoteSourceType: RemoteSourceType.Arena,
        remoteSourceInfo: {
          arenaId: channelId,
          ...(channelSlug ? { arenaSlug: channelSlug } : {}),
          arenaClass: "Collection",
        },
      });
    }

    console.log(`found ${contents.length} items`);
    await createBlocks({
      blocksToInsert: rawArenaBlocksToBlockInsertInfo(contents),
      collectionId: collectionId!,
    });
    await updateLastSyncedInfoForChannel(channelId, {
      lastSyncedAt: new Date().toISOString(),
      lastSyncedBlockCreatedAt: contents[contents.length - 1]?.connected_at,
      lastSyncedBlockId: contents[contents.length - 1]?.id,
    });
    return { title, size: contents.length, collectionId: collectionId! };
  }

  async function getExistingAssetIds(
    assetIds: (string | null | undefined)[],
  ): Promise<string[]> {
    try {
      const validAssetIds = assetIds.filter((id): id is string => !!id);
      if (validAssetIds.length === 0) {
        return [];
      }

      const rows = await db.getAllAsync<{ local_asset_id: string }>(
        inParam(
          `SELECT DISTINCT local_asset_id
             FROM blocks 
             WHERE local_asset_id IN (?#) 
             AND deletion_timestamp IS NULL;`,
          validAssetIds,
        ),
      );

      return rows.map((row) => row.local_asset_id);
    } catch (err) {
      logError(err);
      return [];
    }
  }

  // Count duplicate blocks (Gather-attributed) without deleting.
  async function countDuplicates(): Promise<number> {
    try {
      const result = await db.getFirstAsync<{ count: number }>(
        `
              SELECT COUNT(*) as count
              FROM blocks
              WHERE deletion_timestamp IS NULL
                AND description LIKE ? || '%'
            `,
        [GatherArenaAttribution],
      );
      return result?.count ?? 0;
    } catch (err) {
      logError(err);
      return 0;
    }
  }

  // Find and delete duplicate blocks caused by the sync race condition.
  // Any block with the Gather attribution description is a re-pulled copy
  // from Arena — the local original never has it. So we simply find and
  // delete every block with that description, both locally and from Arena.
  // If Arena deletion fails for a block, its local copy is kept to ensure
  // they stay in sync.
  async function findAndCleanDuplicates(): Promise<{
    found: number;
    deletedLocal: number;
    deletedRemote: number;
    errors: string[];
  }> {
    const errors: string[] = [];
    let deletedLocal = 0;
    let deletedRemote = 0;

    try {
      const rows = await db.getAllAsync<any>(
        `
              SELECT
                b.id,
                b.title,
                b.arena_id,
                c.collection_id,
                col.remote_source_info as collection_remote_source_info
              FROM blocks b
              INNER JOIN connections c ON c.block_id = b.id
              INNER JOIN collections col ON col.id = c.collection_id
              WHERE b.deletion_timestamp IS NULL
                AND b.description LIKE ? || '%'
            `,
        [GatherArenaAttribution],
      );

      const blocksToDelete = rows.map((row) => ({
        id: row.id.toString(),
        arenaId: row.arena_id as string | null,
        channelId: row.collection_remote_source_info
          ? (JSON.parse(row.collection_remote_source_info)?.arenaId ?? null)
          : null,
      }));

      const found = blocksToDelete.length;
      console.log(`[Dedup] Found ${found} Gather-attributed blocks to delete.`);

      for (const block of blocksToDelete) {
        // Delete from Arena first. If this fails, skip local deletion
        // so the block isn't removed from only one side.
        if (block.arenaId && block.channelId && arenaAccessToken) {
          try {
            await removeBlockFromChannel({
              blockId: block.arenaId,
              channelId: block.channelId,
              arenaToken: arenaAccessToken,
            });
            deletedRemote++;
          } catch (err) {
            const msg = `Failed to delete arena block ${block.arenaId} from channel ${block.channelId}, skipping local delete: ${err}`;
            errors.push(msg);
            logError(msg);
            continue;
          }
        }

        try {
          await db.withExclusiveTransactionAsync(async (transaction) => {
            await transaction.runAsync(
              `DELETE FROM connections WHERE block_id = ?;`,
              [block.id],
            );
            await transaction.runAsync(`DELETE FROM blocks WHERE id = ?;`, [
              block.id,
            ]);
          });
          deletedLocal++;
        } catch (err) {
          const msg = `Failed to delete local block ${block.id}: ${err}`;
          errors.push(msg);
          logError(msg);
        }
      }

      if (deletedLocal > 0) {
        invalidateAllBlockFeeds(queryClient);
        for (const block of blocksToDelete) {
          queryClient.invalidateQueries({
            queryKey: ["blocks", { blockId: block.id }],
          });
          queryClient.invalidateQueries({
            queryKey: ["connections", { blockId: block.id }],
          });
        }
        queryClient.invalidateQueries({ queryKey: ["collections"] });
        queryClient.invalidateQueries({ queryKey: ["connections"] });
      }

      console.log(
        `[Dedup] Complete. Deleted ${deletedLocal} local, ${deletedRemote} remote. ${errors.length} errors.`,
      );
    } catch (err) {
      const msg = `Dedup failed: ${err}`;
      errors.push(msg);
      logError(msg);
    }

    return {
      found: deletedLocal + deletedRemote,
      deletedLocal,
      deletedRemote,
      errors,
    };
  }

  return (
    <DatabaseContext.Provider
      value={{
        createBlocks,
        // localBlocks: useMemo(() => {
        //   // only ignore those imported (not directly texted in app)
        //   // this works because adding to arena is done post connection when not importing
        //   return !blocks
        //     ? null
        //     : blocks.filter(
        //         (b) =>
        //           !b.remoteConnectedAt ||
        //           b.remoteConnectedAt.getTime() > b.createdAt.getTime()
        //       );
        // }, [blocks]),
        getBlock,
        updateBlock,
        deleteBlock,
        setShareIntent,
        shareIntent,
        getConnectionsForBlock,
        createCollection,
        updateCollection,
        getCollection,
        getArenaCollectionIds,
        addConnections,
        replaceConnections,
        upsertConnections,
        deleteCollection,
        fullDeleteCollection,
        getCollectionItems,
        syncNewRemoteItems,
        syncAllRemoteItems,
        syncBlockToArena,
        tryImportArenaChannel,
        selectedReviewCollection: selectedReviewCollection?.toString() || null,
        setSelectedReviewCollection,
        getBlocks,
        getCollections,
        getExistingAssetIds,
        // cleanup utilities
        getUnconnectedBlockCount,
        deleteUnconnectedBlocks,
        offloadCollectionBlocks,
        mergeCollections,
        // internal
        db,
        initDatabases,
        trySyncPendingArenaBlocks,
        getPendingArenaBlocks: getPendingArenaConnections,
        trySyncNewArenaBlocks,
        findAndCleanDuplicates,
        countDuplicates,
        repairArenaUploadErrors,
      }}
    >
      {children}
    </DatabaseContext.Provider>
  );
}

export function useBlockConnections(blockId: string) {
  const { getConnectionsForBlock } = useContext(DatabaseContext);
  return useQuery({
    queryKey: ["connections", { blockId }],
    queryFn: async () => {
      return await getConnectionsForBlock(blockId);
    },
  });
}

export function useTotalBlockCount() {
  const { db } = useContext(DatabaseContext);

  async function getBlockCount(): Promise<number> {
    const result = await db.getFirstAsync<{ count: number }>(
      `SELECT COUNT(*) as count FROM blocks WHERE blocks.deletion_timestamp IS NULL;`,
    );
    return result?.count ?? 0;
  }
  return useQuery({
    queryKey: ["blocks", "count"],
    queryFn: getBlockCount,
  });
}

export function useTotalCollectionCount() {
  const { db } = useContext(DatabaseContext);

  async function getCollectionCount(): Promise<number> {
    const result = await db.getFirstAsync<{ count: number }>(
      `SELECT COUNT(*) as count FROM collections;`,
    );
    return result?.count ?? 0;
  }
  return useQuery({
    queryKey: ["collections", "count"],
    queryFn: getCollectionCount,
  });
}

export function useTotalConnectionCount() {
  const { db } = useContext(DatabaseContext);

  async function getConnectionCount(): Promise<number> {
    const result = await db.getFirstAsync<{ count: number }>(
      `SELECT COUNT(*) as count FROM connections;`,
    );
    return result?.count ?? 0;
  }
  return useQuery({
    queryKey: ["connections", "count"],
    queryFn: getConnectionCount,
  });
}

export function useUncategorizedBlocks() {
  const { db } = useContext(DatabaseContext);

  return useQuery({
    queryKey: ["blocks", { type: "uncategorized" }],
    queryFn: async () => {
      // TODO: add a user_id predicate after migrating the table
      const events = await db.getAllAsync<any>(`
        SELECT * FROM (
        SELECT  blocks.id,
                blocks.content,
                blocks.title,
                blocks.type,
                blocks.source,
                blocks.created_timestamp,
                COUNT(connections.collection_id) AS num_connections
        FROM blocks
        LEFT JOIN connections ON connections.block_id = blocks.id
        WHERE blocks.deletion_timestamp IS NULL
        GROUP BY 1,2,3,4,5,6) AS c
        WHERE c.num_connections = 0
        ORDER BY c.created_timestamp DESC;`);

      const newEvents = events.map((event) => {
        const mapped = mapSnakeCaseToCamelCaseProperties(event);
        return {
          ...mapped,
          content: mapBlockContentToPath(mapped.content, mapped.type),
          createdAt: convertDbTimestampToDate(mapped.createdTimestamp),
        } as Block;
      });
      return newEvents;
    },
  });
}

export function useCollections({
  searchValue,
  selectedCollectionId,
}: {
  searchValue?: string;
  selectedCollectionId?: string;
}) {
  const { getCollections, getCollection } = useContext(DatabaseContext);
  const [selectedCollection, setSelectedCollection] =
    useState<Collection | null>(null);
  const debouncedSearch = useDebounceValue(searchValue, 300);

  // TODO: toast the error
  const {
    data,
    error,
    isLoading,
    isFetchingNextPage,
    fetchNextPage,
    hasNextPage,
  } = useInfiniteQuery({
    queryKey: ["collections", { search: debouncedSearch }],
    queryFn: async ({ pageParam: page, queryKey }) => {
      const [_, { search }] = queryKey;

      const collections = await getCollections({
        page,
        search: search as string,
      });
      return {
        collections,
        nextId: collections.length < CollectionSelectLimit ? null : page + 1,
        previousId: page === 0 ? null : page - 1,
      };
    },
    initialPageParam: 0,
    getPreviousPageParam: (firstPage) => firstPage?.previousId ?? undefined,
    getNextPageParam: (lastPage) => lastPage?.nextId ?? undefined,
  });

  const collections = useMemo(
    () => data?.pages.flatMap((p) => p.collections),
    [data],
  );

  useEffect(() => {
    if (!selectedCollectionId) {
      setSelectedCollection(null);
      return;
    }
    void (async () => {
      setSelectedCollection(await getCollection(selectedCollectionId));
    })();
  }, [selectedCollectionId]);

  // NOTE: kinda jank because if it's not present in first page, it will disappear when it comes in a later page.. but
  // feels a little better than always having it be on top? idk
  const showSelectedCollection = useMemo(() => {
    return selectedCollectionId &&
      !collections?.some((c) => c.id === selectedCollectionId)
      ? true
      : false;
  }, [selectedCollectionId, collections]);

  const allCollections = useMemo(() => {
    return [
      ...(showSelectedCollection && selectedCollection
        ? [selectedCollection]
        : []),
      ...(collections || []),
    ];
  }, [collections, selectedCollection, showSelectedCollection]);

  const fetchMoreCollections = useCallback(() => {
    if (isFetchingNextPage || !hasNextPage) {
      return;
    }

    fetchNextPage();
  }, [isFetchingNextPage, hasNextPage, fetchNextPage]);

  const debouncedFetchMoreCollections = useDebounce(fetchMoreCollections, 300);

  return {
    collections: allCollections,
    isLoading,
    debouncedFetchMoreCollections,
    isFetchingNextPage,
  };
}

// Full-text-ish search across blocks (title, description, and text content).
export function useBlockSearch(searchValue: string) {
  const { getBlocks } = useContext(DatabaseContext);
  const debouncedSearch = useDebounceValue(searchValue, 300);
  const trimmedSearch = (debouncedSearch || "").trim();

  const {
    data,
    isLoading,
    isFetching,
    isFetchingNextPage,
    fetchNextPage,
    hasNextPage,
  } = useInfiniteQuery({
    queryKey: ["blocks", { search: trimmedSearch }],
    queryFn: async ({ pageParam: page, queryKey }) => {
      const [_, { search }] = queryKey as [string, { search: string }];
      const blocks = await getBlocks({ page, search });
      return {
        blocks,
        nextId: blocks.length < BlockSelectLimit ? null : page + 1,
        previousId: page === 0 ? null : page - 1,
      };
    },
    initialPageParam: 0,
    getPreviousPageParam: (firstPage) => firstPage?.previousId ?? undefined,
    getNextPageParam: (lastPage) => lastPage?.nextId ?? undefined,
    enabled: trimmedSearch.length > 0,
  });

  const blocks = useMemo(() => data?.pages.flatMap((p) => p.blocks), [data]);

  const fetchMore = useCallback(() => {
    if (isFetchingNextPage || !hasNextPage) {
      return;
    }
    fetchNextPage();
  }, [isFetchingNextPage, hasNextPage, fetchNextPage]);

  return {
    blocks: trimmedSearch.length > 0 ? blocks : undefined,
    isLoading: isLoading && trimmedSearch.length > 0,
    isFetching,
    isFetchingNextPage,
    fetchMore,
    hasSearch: trimmedSearch.length > 0,
  };
}

export function useCollection(collectionId: string) {
  const { getCollection } = useContext(DatabaseContext);

  return useQuery({
    queryKey: ["collection", { collectionId }],
    queryFn: async () => {
      return await getCollection(collectionId);
    },
  });
}
export function useBlock(blockId: string) {
  const { getBlock } = useContext(DatabaseContext);

  return useQuery({
    queryKey: ["blocks", { blockId }],
    queryFn: async () => {
      return await getBlock(blockId);
    },
  });
}
