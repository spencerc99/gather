// ABOUTME: Verifies block batches insert every item one at a time, in order.
// ABOUTME: Covers the partial-failure report the composer uses to unstage saved items.
import { describe, expect, it } from "@jest/globals";
import { BlockBatchError, createBlockBatch } from "./blockBatch";

// Mimics Expo SQLite exclusive transactions without a busy timeout: a second
// writer that starts while another write is open fails with SQLITE_BUSY.
function createLockingWriter() {
  let writing = false;
  const committed: string[] = [];
  const write = async (content: string) => {
    if (writing) {
      throw new Error("database is locked");
    }
    writing = true;
    try {
      // The native module yields between statements of a transaction.
      await new Promise((resolve) => setImmediate(resolve));
      committed.push(content);
      return committed.length;
    } finally {
      writing = false;
    }
  };
  return { write, committed };
}

describe("createBlockBatch", () => {
  it("saves every item of a multi-item submit", async () => {
    const { write, committed } = createLockingWriter();
    const items = ["photo 1", "photo 2", "photo 3", "photo 4", "text"];

    await expect(createBlockBatch(items, write)).resolves.toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(committed).toEqual(items);
  });

  it("drops all but one item when writes overlap (the shipped Promise.all bug)", async () => {
    const { write, committed } = createLockingWriter();
    const items = ["photo 1", "photo 2", "photo 3"];

    await expect(Promise.all(items.map(write))).rejects.toThrow(
      "database is locked",
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(committed).toEqual(["photo 1"]);
  });

  it("reports which items were saved before a failure", async () => {
    const failure = new Error("disk full");
    const attempted: number[] = [];

    const error = await createBlockBatch([1, 2, 3], async (item) => {
      attempted.push(item);
      if (item === 3) {
        throw failure;
      }
      return `block-${item}`;
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(BlockBatchError);
    const batchError = error as BlockBatchError<string>;
    expect(batchError.results).toEqual(["block-1", "block-2"]);
    expect(batchError.total).toBe(3);
    expect(batchError.failure).toBe(failure);
    expect(batchError.message).toBe("Saved 2 of 3 items: disk full");
    expect(attempted).toEqual([1, 2, 3]);
  });

  it("does nothing for an empty batch", async () => {
    await expect(
      createBlockBatch([], async () => {
        throw new Error("empty batch wrote a block");
      }),
    ).resolves.toEqual([]);
  });
});
