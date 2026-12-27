// ABOUTME: Runs the search filters against a real SQLite database.
// ABOUTME: Covers matched fields, several words, quotes, wildcards, and result order.
import { beforeEach, describe, expect, it } from "@jest/globals";
import {
  getBlockSearchFilter,
  getBlockSearchOrder,
  getCollectionSearchFilter,
} from "./blockSearch";

// Jest does not resolve node:sqlite as a core module, so load it from the process.
const { DatabaseSync } = (process as any).getBuiltinModule("node:sqlite");

let db: any;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE blocks (id INTEGER PRIMARY KEY, type TEXT, title TEXT, description TEXT,
      content TEXT, source TEXT, location_data TEXT, created_timestamp TEXT);
    CREATE TABLE collections (id INTEGER PRIMARY KEY, title TEXT, description TEXT);
    CREATE TABLE connections (block_id INTEGER, collection_id INTEGER);
    INSERT INTO blocks VALUES
      (1, 'text', NULL, NULL, 'Moss garden in Kyoto', NULL, NULL, '2026-01-01 00:00:00'),
      (2, 'image', 'Garden gate', NULL, 'photos/moss.jpg', NULL,
        '{"city":"Lisbon","country":"Portugal"}', '2026-01-02 00:00:00'),
      (3, 'link', 'Reading list', NULL, '', 'https://worrydream.com/garden', 'not json', '2026-01-03 00:00:00'),
      (4, 'image', NULL, 'it''s 100% "wool"', 'photos/a.jpg', NULL, NULL, '2026-01-04 00:00:00'),
      (5, 'image', NULL, NULL, 'photos/b.jpg', NULL, NULL, '2026-01-05 00:00:00');
    INSERT INTO collections VALUES (1, 'Spencer''s textures', NULL), (2, 'Plants', 'things that grow');
    INSERT INTO connections VALUES (5, 1), (4, 1), (1, 2);
  `);
});

function searchBlocks(search: string): number[] {
  const filter = getBlockSearchFilter(search);
  const order = getBlockSearchOrder(search);
  return db
    .prepare(
      `SELECT blocks.id FROM blocks WHERE 1 = 1${filter.clause} ${order.clause}`,
    )
    .all(...filter.params, ...order.params)
    .map((row: { id: number }) => row.id);
}

function searchCollections(search: string): number[] {
  const { clause, params } = getCollectionSearchFilter(search);
  return db
    .prepare(`SELECT id FROM collections WHERE ${clause} ORDER BY id`)
    .all(...params)
    .map((row: { id: number }) => row.id);
}

describe("block search", () => {
  it("ranks title matches, then text, then links", () => {
    expect(searchBlocks("garden")).toEqual([2, 1, 3]);
  });

  it("needs every word, in any order and across fields", () => {
    expect(searchBlocks("kyoto moss")).toEqual([1]);
    expect(searchBlocks("gate lisbon")).toEqual([2]);
    expect(searchBlocks("kyoto lisbon")).toEqual([]);
  });

  it("finds blocks by place, website, and collection", () => {
    expect(searchBlocks("portugal")).toEqual([2]);
    expect(searchBlocks("worrydream")).toEqual([3]);
    expect(searchBlocks("textures")).toEqual([5, 4]);
  });

  it("does not match place field names or media file paths", () => {
    expect(searchBlocks("country")).toEqual([]);
    expect(searchBlocks("photos")).toEqual([]);
  });

  it("treats wildcards literally and matches straight and curly quotes", () => {
    expect(searchBlocks("100%")).toEqual([4]);
    expect(searchBlocks("%")).toEqual([4]);
    expect(searchBlocks("it’s")).toEqual([4]);
    expect(searchBlocks("“wool”")).toEqual([4]);
  });

  it("adds no filter for a blank search", () => {
    expect(getBlockSearchFilter("  ")).toEqual({ clause: "", params: [] });
  });
});

describe("collection search", () => {
  it("handles apostrophes and several words", () => {
    expect(searchCollections("spencer's")).toEqual([1]);
    expect(searchCollections("textures spencer’s")).toEqual([1]);
    expect(searchCollections("plants grow")).toEqual([2]);
  });
});
