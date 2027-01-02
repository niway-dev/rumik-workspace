export type HomeSearch = {
  filter?: "assigned" | "created";
  peek?: string;
};

/** The Home route search: the list tab and the issue whose peek is open. */
export function parseHomeSearch(search: Record<string, unknown>): HomeSearch {
  return {
    ...(search.filter === "assigned" || search.filter === "created"
      ? { filter: search.filter }
      : {}),
    ...(typeof search.peek === "string" && search.peek !== "" ? { peek: search.peek } : {}),
  };
}
