import { describe, expect, it, vi } from "vitest";
import { createNoteAndDictate } from "./create-and-dictate";

describe("createNoteAndDictate", () => {
  it("creates the note, opens it, then starts dictation, in that order", async () => {
    const order: string[] = [];
    const id = await createNoteAndDictate({
      createNote: async () => (order.push("create"), "n9"),
      open: () => void order.push("open"),
      dictate: async (noteId) => void order.push(`dictate:${noteId}`),
    });
    expect(id).toBe("n9");
    expect(order).toEqual(["create", "open", "dictate:n9"]);
  });

  it("does not dictate for a plain new note", async () => {
    const open = vi.fn();
    await createNoteAndDictate({ createNote: async () => "n1", open });
    expect(open).toHaveBeenCalledWith("n1");
  });

  it("does not open or dictate when the create fails", async () => {
    const open = vi.fn();
    const dictate = vi.fn(async () => {});
    await expect(
      createNoteAndDictate({
        createNote: async () => {
          throw new Error("not ready");
        },
        open,
        dictate,
      }),
    ).rejects.toThrow("not ready");
    expect(open).not.toHaveBeenCalled();
    expect(dictate).not.toHaveBeenCalled();
  });
});
