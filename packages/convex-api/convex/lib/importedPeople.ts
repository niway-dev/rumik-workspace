import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";

// The rows of `importedIssues` and `importedPeople`, over the raw database or `ctx.sys.db`. See
// docs/features/linear-importer.md.

type Reader = GenericDatabaseReader<DataModel>;
type Writer = GenericDatabaseWriter<DataModel>;

const EMAIL_IN_TEXT = /[^\s<>()[\]"',;:]+@[^\s<>()[\]"',;:]+/g;

/**
 * `text` without any email address, so a name can be shown to an agent: a source tool often puts the
 * address in the name. With nothing left, the part of `email` before the `@`.
 */
export function withoutEmails(text: string, email: string): string {
  const left = text
    .replace(EMAIL_IN_TEXT, "")
    .replace(/<\s*>|\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return left === "" ? email.split("@")[0]! : left;
}

export async function findPerson(db: Reader, workspaceId: string, personId: string) {
  const person = await db
    .query("importedPeople")
    .withIndex("by_logical_id", (q) => q.eq("id", personId))
    .first();
  return person !== null && person.workspaceId === workspaceId ? person : null;
}

export const isExpired = (person: Doc<"importedPeople">, now: number) => person.expiresAt <= now;

export async function firstImportedIssue(db: Reader, workspaceId: string, issueId: string) {
  return await db
    .query("importedIssues")
    .withIndex("by_ws_issue", (q) => q.eq("workspaceId", workspaceId).eq("issueId", issueId))
    .first();
}

/** Deletes the person once no issue links to it; `true` when it did. */
export async function deletePersonIfUnlinked(
  db: Writer,
  workspaceId: string,
  personId: string,
): Promise<boolean> {
  const link = await db
    .query("importedIssues")
    .withIndex("by_ws_person", (q) => q.eq("workspaceId", workspaceId).eq("personId", personId))
    .first();
  if (link !== null) return false;
  const person = await findPerson(db, workspaceId, personId);
  if (person === null) return false;
  await db.delete(person._id);
  return true;
}

export async function deleteImportedIssue(db: Writer, row: Doc<"importedIssues">): Promise<void> {
  await db.delete(row._id);
  if (row.personId !== undefined) {
    await deletePersonIfUnlinked(db, row.workspaceId, row.personId);
  }
}

export async function moveImportedIssue(
  db: Writer,
  workspaceId: string,
  issueId: string,
  teamId: string,
): Promise<void> {
  const row = await firstImportedIssue(db, workspaceId, issueId);
  if (row !== null) await db.patch(row._id, { teamId });
}

/**
 * Unlinks up to `limit` issues from the person and, once none is left, deletes the person. Returns
 * the links it read and whether the person is gone.
 */
export async function erasePersonBatch(
  db: Writer,
  person: Doc<"importedPeople">,
  limit: number,
): Promise<{ links: Doc<"importedIssues">[]; done: boolean }> {
  const links = await db
    .query("importedIssues")
    .withIndex("by_ws_person", (q) =>
      q.eq("workspaceId", person.workspaceId).eq("personId", person.id),
    )
    .take(limit);
  for (const link of links) await db.patch(link._id, { personId: undefined });
  const done = links.length < limit;
  if (done) await db.delete(person._id);
  return { links, done };
}

/** One person as an account export or an operator export shows it: no id of another person. */
export function toPersonalData(person: Doc<"importedPeople">) {
  const { workspaceId, source, externalId, name, email } = person;
  const { noticeVersion, createdAt, expiresAt } = person;
  return { workspaceId, source, externalId, name, email, noticeVersion, createdAt, expiresAt };
}
