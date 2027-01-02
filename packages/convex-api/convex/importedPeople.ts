import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { requireEmail } from "./accountDeletion";
import { operatorAuditActor, writeAuditEvent } from "./lib/auditLog";
import { appError } from "./lib/errors";
import { erasePersonBatch, toPersonalData } from "./lib/importedPeople";

// Operator functions for a person an import kept, who may have no account. See
// docs/features/data-export-and-deletion.md.

const EXPORT_PAGE = 50;
/** People and links one erase mutation handles. */
const ERASE_PEOPLE = 20;
const ERASE_LINKS = 200;

export const personalDataPage = internalQuery({
  args: { email: v.string(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { email, cursor }) => {
    const page = await ctx.db
      .query("importedPeople")
      .withIndex("by_email", (q) => q.eq("email", email))
      .paginate({ numItems: EXPORT_PAGE, cursor });
    return {
      people: page.page.map(toPersonalData),
      cursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const eraseByEmailBatch = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }): Promise<{ erased: number; more: boolean }> => {
    const people = await ctx.db
      .query("importedPeople")
      .withIndex("by_email", (q) => q.eq("email", email))
      .take(ERASE_PEOPLE);
    let erased = 0;
    let budget = ERASE_LINKS;
    for (const person of people) {
      if (budget <= 0) break;
      const batch = await erasePersonBatch(ctx.db, person, budget);
      budget -= batch.links.length;
      if (batch.done) erased += 1;
    }
    return { erased, more: erased < people.length || people.length === ERASE_PEOPLE };
  },
});

export const recordOperatorAction = internalMutation({
  args: {
    action: v.union(v.literal("imported_people.exported"), v.literal("imported_people.erased")),
    count: v.number(),
    operatorEmail: v.optional(v.string()),
  },
  handler: async (ctx, { action, count, operatorEmail }): Promise<null> => {
    await writeAuditEvent(ctx.db, {
      action,
      actor: await operatorAuditActor(operatorEmail),
      outcome: "success",
      metadata: { count },
    });
    return null;
  },
});

type PersonalData = ReturnType<typeof toPersonalData>;

export const exportByEmail = internalAction({
  args: { email: v.string(), operatorEmail: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ people: PersonalData[] }> => {
    const email = requireEmail(args.email);
    const people: PersonalData[] = [];
    let cursor: string | null = null;
    for (;;) {
      const page: { people: PersonalData[]; cursor: string; isDone: boolean } = await ctx.runQuery(
        internal.importedPeople.personalDataPage,
        { email, cursor },
      );
      people.push(...page.people);
      if (page.isDone) break;
      cursor = page.cursor;
    }
    await ctx.runMutation(internal.importedPeople.recordOperatorAction, {
      action: "imported_people.exported",
      count: people.length,
      operatorEmail: args.operatorEmail,
    });
    return { people };
  },
});

/** Without `confirmEmail` it only counts. */
export const eraseByEmail = internalAction({
  args: {
    email: v.string(),
    confirmEmail: v.optional(v.string()),
    operatorEmail: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ dryRun: boolean; people: number }> => {
    const email = requireEmail(args.email);
    if (args.confirmEmail === undefined) {
      let people = 0;
      let cursor: string | null = null;
      for (;;) {
        const page: { people: PersonalData[]; cursor: string; isDone: boolean } =
          await ctx.runQuery(internal.importedPeople.personalDataPage, { email, cursor });
        people += page.people.length;
        if (page.isDone) break;
        cursor = page.cursor;
      }
      return { dryRun: true, people };
    }
    if (requireEmail(args.confirmEmail) !== email) {
      throw appError("VALIDATION", "confirmEmail must be the same email");
    }
    let erased = 0;
    for (;;) {
      const batch: { erased: number; more: boolean } = await ctx.runMutation(
        internal.importedPeople.eraseByEmailBatch,
        { email },
      );
      erased += batch.erased;
      if (!batch.more) break;
    }
    await ctx.runMutation(internal.importedPeople.recordOperatorAction, {
      action: "imported_people.erased",
      count: erased,
      operatorEmail: args.operatorEmail,
    });
    return { dryRun: false, people: erased };
  },
});
