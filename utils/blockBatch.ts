// ABOUTME: Creates a batch of blocks and preserves their input order.
// ABOUTME: Keeps each block's database transaction from overlapping the next.

// Thrown when a block in the batch fails. Earlier blocks were already committed
// in their own transactions, so `results` lists them for the caller to account for.
export class BlockBatchError<Result> extends Error {
  constructor(
    public readonly results: Result[],
    public readonly total: number,
    public readonly failure: unknown,
  ) {
    super(
      `Saved ${results.length} of ${total} items: ${
        failure instanceof Error ? failure.message : String(failure)
      }`,
    );
    this.name = "BlockBatchError";
  }
}

export async function createBlockBatch<Block, Result>(
  blocks: Block[],
  createBlock: (block: Block) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = [];
  for (const block of blocks) {
    try {
      results.push(await createBlock(block));
    } catch (error) {
      throw new BlockBatchError(results, blocks.length, error);
    }
  }
  return results;
}
