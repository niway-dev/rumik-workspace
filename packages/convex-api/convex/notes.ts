import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import * as model from "./model/notes";

const noteMode = v.union(v.literal("quick"), v.literal("meeting"));

// Notes are private to their owner: every function here refuses an agent first, and the scope of a
// note is the caller's own `user:` scope, never an argument.

export const createNote = guardedMutation({
  args: {
    operationId: v.string(),
    noteId: v.string(),
    title: v.string(),
    mode: noteMode,
    tags: v.optional(v.array(v.string())),
  },
  handler: (ctx, args) => model.createNote(ctx, ctx.access, args),
});

export const updateNote = guardedMutation({
  args: {
    operationId: v.string(),
    noteId: v.string(),
    patch: v.object({
      title: v.optional(v.string()),
      tags: v.optional(v.array(v.string())),
      mode: v.optional(noteMode),
    }),
  },
  handler: (ctx, args) => model.updateNote(ctx, ctx.access, args),
});

export const archiveNote = guardedMutation({
  args: { operationId: v.string(), noteId: v.string() },
  handler: (ctx, args) => model.archiveNote(ctx, ctx.access, args),
});

export const saveNoteBody = guardedMutation({
  args: {
    operationId: v.string(),
    noteId: v.string(),
    baseRev: v.number(),
    content: v.any(),
  },
  handler: (ctx, args) => model.saveNoteBody(ctx, ctx.access, args),
});

export const getNoteBody = guardedQuery({
  args: { noteId: v.string() },
  handler: (ctx, args) => model.getNoteBody(ctx, ctx.access, args),
});

export const getNote = guardedQuery({
  args: { noteId: v.string() },
  handler: (ctx, args) => model.getNote(ctx, ctx.access, args),
});

export const listNotes = guardedQuery({
  args: {},
  handler: (ctx) => model.listNotes(ctx, ctx.access),
});
