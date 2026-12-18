import { describe, expect, it } from "vitest";
import { MOVE_REFUSALS, boardMoveBlock } from "../board-moves";

const live = { draft: false, unsynced: false };

describe("boardMoveBlock", () => {
  it("lets a writer move a synced card", () => {
    expect(boardMoveBlock({ canWrite: true, draftMode: false }, live)).toBeNull();
    expect(boardMoveBlock({ canWrite: true, draftMode: true }, live)).toBeNull();
  });

  it("refuses a read-only member first", () => {
    expect(
      boardMoveBlock({ canWrite: false, draftMode: false }, { draft: true, unsynced: true }),
    ).toBe(MOVE_REFUSALS.readOnly);
  });

  it("refuses a card created in the current draft", () => {
    expect(
      boardMoveBlock({ canWrite: true, draftMode: true }, { draft: true, unsynced: false }),
    ).toBe(MOVE_REFUSALS.draftCreate);
  });

  it("refuses a card still syncing in Draft mode only", () => {
    const syncing = { draft: false, unsynced: true };
    expect(boardMoveBlock({ canWrite: true, draftMode: true }, syncing)).toBe(
      MOVE_REFUSALS.syncing,
    );
    expect(boardMoveBlock({ canWrite: true, draftMode: false }, syncing)).toBeNull();
  });
});
