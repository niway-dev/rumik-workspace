export type HomeSearch = {
  filter?: "assigned" | "created";
  peek?: string;
};

export function parseHomeSearch(search: Record<string, unknown>): HomeSearch {
  return {
    ...(search.filter === "assigned" || search.filter === "created"
      ? { filter: search.filter }
      : {}),
    ...(typeof search.peek === "string" && search.peek !== "" ? { peek: search.peek } : {}),
  };
}
