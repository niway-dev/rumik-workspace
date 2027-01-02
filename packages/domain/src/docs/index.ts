// Pure document helpers shared by the web and the desktop Docs Explorer: the folder tree, the four
// sections, the `a/b` compaction, the filter, the outline and the `specDocId` candidates. No I/O,
// no React. Exposed as `@rumik/domain/docs`.
export * from "./explorer";
// The deterministic 3-way block merge of an offline doc edit (Layer 7.3).
export * from "./merge";
// The open `ConflictResolver` hook and its prompt/validation helpers (Layer 7.3).
export * from "./conflict-resolver";
// The AI formalization of a private note (Quick Notes, Layer 5).
export * from "./note-ai";
export * from "./note-context";
// The desktop `.md` mirror layout (Layer 7.6).
export * from "./mirror-layout";
// The manual tag normalization a client shares with the server.
export * from "./tags";
// The path and key of a doc outside the explorer (the command menu).
export * from "./path";
// The patch rules for an issue's linked documents.
export * from "./issue-docs";
// The "Welcome to Docs" tour body.
export * from "./tour";
// Shared body size measurement and thresholds for docs and notes.
export * from "./body-size";
export * from "./split";
// How long closed drafts stay recoverable.
export * from "./retention";
// The document timeline: its entries and sessions.
export * from "./timeline";
