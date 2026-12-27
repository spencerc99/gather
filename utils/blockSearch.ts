// ABOUTME: Builds the parameterized text filters used by block and collection search.
// ABOUTME: Matches every typed word and treats SQL wildcards as literal search text.

interface SqlFragment {
  clause: string;
  params: string[];
}

export function getSearchTerms(search?: string): string[] {
  return (search ?? "").trim().split(/\s+/).filter(Boolean);
}

// iOS types curly quotes while imported text often has straight ones, so a quote
// matches any single character.
function getLikePattern(term: string): string {
  const escaped = term
    .replace(/[\\%_]/g, "\\$&")
    .replace(/['‘’"“”]/g, "_");
  return `%${escaped}%`;
}

const like = (column: string) => `${column} LIKE ? ESCAPE '\\'`;

// Media content is a file path or thumbnail, so only text blocks match on it.
const BlockTextMatches = [
  like("blocks.title"),
  like("blocks.description"),
  `(blocks.type = 'text' AND ${like("blocks.content")})`,
];

const BlockLocationText = `CASE WHEN json_valid(blocks.location_data) THEN ${[
  "name",
  "street",
  "city",
  "region",
  "country",
]
  .map((field) => `COALESCE(json_extract(blocks.location_data, '$.${field}'), '')`)
  .join(" || ' ' || ")} END`;

const BlockContextMatches = [
  like("blocks.source"),
  like(BlockLocationText),
  `EXISTS (
    SELECT 1 FROM connections AS search_connections
    JOIN collections AS search_collections
      ON search_collections.id = search_connections.collection_id
    WHERE search_connections.block_id = blocks.id
      AND ${like("search_collections.title")}
  )`,
];

function matchEveryTerm(terms: string[], matches: string[]): SqlFragment {
  return {
    clause: terms.map(() => `(${matches.join(" OR ")})`).join(" AND "),
    params: terms.flatMap((term) =>
      matches.map(() => getLikePattern(term)),
    ),
  };
}

export function getBlockSearchFilter(search?: string): SqlFragment {
  const terms = getSearchTerms(search);
  if (terms.length === 0) return { clause: "", params: [] };
  const { clause, params } = matchEveryTerm(terms, [
    ...BlockTextMatches,
    ...BlockContextMatches,
  ]);
  return { clause: ` AND ${clause}`, params };
}

// Title matches first, then the block's own text, then its link, place, or collections.
export function getBlockSearchOrder(search: string): SqlFragment {
  const terms = getSearchTerms(search);
  const title = matchEveryTerm(terms, [like("blocks.title")]);
  const text = matchEveryTerm(terms, BlockTextMatches);
  return {
    clause: `ORDER BY CASE WHEN ${title.clause} THEN 0 WHEN ${text.clause} THEN 1 ELSE 2 END, blocks.created_timestamp DESC, blocks.id DESC`,
    params: [...title.params, ...text.params],
  };
}

export function getCollectionSearchFilter(search?: string): SqlFragment {
  return matchEveryTerm(getSearchTerms(search), [
    like("collections.title"),
    like("collections.description"),
  ]);
}
