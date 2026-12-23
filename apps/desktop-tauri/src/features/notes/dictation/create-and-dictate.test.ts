import { describe, expect, it, vi } from "vitest";
import { createNoteAndDictate, recordNoteCommand } from "./create-and-dictate";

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

describe("recordNoteCommand", () => {
  it("resumes a paused session and never creates a note", () => {
    const resume = vi.fn(async () => {});
    const recordNewNote = vi.fn();
    recordNoteCommand({ phase: "paused", resume, recordNewNote });
    expect(resume).toHaveBeenCalledTimes(1);
    expect(recordNewNote).not.toHaveBeenCalled();
  });

  it.each(["idle", "starting", "listening", "draining", "error"] as const)(
    "records a new note while %s",
    (phase) => {
      const resume = vi.fn(async () => {});
      const recordNewNote = vi.fn();
      recordNoteCommand({ phase, resume, recordNewNote });
      expect(recordNewNote).toHaveBeenCalledTimes(1);
      expect(resume).not.toHaveBeenCalled();
    },
  );
});
