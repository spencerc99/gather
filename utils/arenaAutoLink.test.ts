// ABOUTME: Verifies new collections are linked to new Are.na channels when enabled.
// ABOUTME: Covers the setting gate, failure queueing, and the retry pass.
import { describe, expect, it, jest } from "@jest/globals";
import {
  ArenaAutoLinkStore,
  autoLinkNewCollection,
  retryPendingArenaAutoLinks,
  shouldAutoLinkNewCollection,
} from "./arenaAutoLink";
import { RemoteSourceType } from "./dataTypes";

function memoryStore(initial: string[] = []): ArenaAutoLinkStore {
  let ids = [...initial];
  return {
    get: () => ids,
    set: (next) => {
      ids = [...next];
    },
  };
}

function makeDeps(overrides: Record<string, unknown> = {}) {
  let nextChannelId = 100;
  return {
    accessToken: "token",
    store: memoryStore(),
    inFlight: new Set<string>(),
    createChannel: jest.fn(async ({ title }: { title: string }) => ({
      newChannel: { id: nextChannelId++, slug: `${title}-slug` },
    })),
    linkCollection: jest.fn(async () => undefined),
    onError: jest.fn(),
    ...overrides,
  };
}

describe("shouldAutoLinkNewCollection", () => {
  it("only links local collections when enabled and logged in", () => {
    expect(
      shouldAutoLinkNewCollection({ enabled: true, arenaAccessToken: "t" }),
    ).toBe(true);
    expect(
      shouldAutoLinkNewCollection({ enabled: false, arenaAccessToken: "t" }),
    ).toBe(false);
    expect(
      shouldAutoLinkNewCollection({ enabled: null, arenaAccessToken: "t" }),
    ).toBe(false);
    expect(
      shouldAutoLinkNewCollection({ enabled: true, arenaAccessToken: null }),
    ).toBe(false);
    expect(
      shouldAutoLinkNewCollection({
        enabled: true,
        arenaAccessToken: "t",
        remoteSourceType: RemoteSourceType.Arena,
      }),
    ).toBe(false);
  });
});

describe("autoLinkNewCollection", () => {
  it("creates a channel and links the collection to it", async () => {
    const deps = makeDeps();
    const info = await autoLinkNewCollection(
      { collectionId: "7", title: "plants" },
      deps,
    );

    expect(deps.createChannel).toHaveBeenCalledWith({
      accessToken: "token",
      title: "plants",
    });
    expect(info).toEqual({
      arenaId: "100",
      arenaSlug: "plants-slug",
      arenaClass: "Collection",
    });
    expect(deps.linkCollection).toHaveBeenCalledWith("7", info);
    expect(deps.store.get()).toEqual([]);
    expect(deps.inFlight.size).toBe(0);
  });

  it("queues the collection and does not throw when channel creation fails", async () => {
    const error = new Error("Network request failed");
    const deps = makeDeps({
      createChannel: jest.fn(async () => {
        throw error;
      }),
    });

    await expect(
      autoLinkNewCollection({ collectionId: "7", title: "plants" }, deps),
    ).resolves.toBeNull();
    expect(deps.linkCollection).not.toHaveBeenCalled();
    expect(deps.onError).toHaveBeenCalledWith(error);
    expect(deps.store.get()).toEqual(["7"]);
    expect(deps.inFlight.size).toBe(0);
  });
});

describe("retryPendingArenaAutoLinks", () => {
  it("links queued collections using their current title", async () => {
    const deps = makeDeps({ store: memoryStore(["1", "2"]) });
    const getCollection = jest.fn(async (id: string) => ({
      title: `renamed ${id}`,
    }));

    const result = await retryPendingArenaAutoLinks({ ...deps, getCollection });

    expect(result).toEqual({ linked: 2, remaining: 0 });
    expect(deps.createChannel).toHaveBeenNthCalledWith(1, {
      accessToken: "token",
      title: "renamed 1",
    });
    expect(deps.linkCollection).toHaveBeenCalledTimes(2);
  });

  it("drops deleted or already linked collections without creating channels", async () => {
    const deps = makeDeps({ store: memoryStore(["gone", "linked"]) });
    const getCollection = jest.fn(async (id: string) => {
      if (id === "gone") {
        throw new Error(`Collection ${id} not found!`);
      }
      return { title: id, remoteSourceType: RemoteSourceType.Arena };
    });

    const result = await retryPendingArenaAutoLinks({ ...deps, getCollection });

    expect(result).toEqual({ linked: 0, remaining: 0 });
    expect(deps.createChannel).not.toHaveBeenCalled();
  });

  it("skips in-flight collections and stops at the first failure", async () => {
    const deps = makeDeps({
      store: memoryStore(["busy", "3", "4"]),
      createChannel: jest.fn(async () => {
        throw new Error("offline");
      }),
    });
    deps.inFlight.add("busy");
    const getCollection = jest.fn(async (id: string) => ({ title: id }));

    const result = await retryPendingArenaAutoLinks({ ...deps, getCollection });

    expect(deps.createChannel).toHaveBeenCalledTimes(1);
    expect(getCollection).toHaveBeenCalledWith("3");
    expect(getCollection).not.toHaveBeenCalledWith("busy");
    expect(result).toEqual({ linked: 0, remaining: 3 });
    expect(deps.onError).toHaveBeenCalledTimes(1);
  });
});
