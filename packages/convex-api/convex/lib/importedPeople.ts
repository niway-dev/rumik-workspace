import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";

// See docs/features/linear-importer.md.

type Reader = GenericDatabaseReader<DataModel>;
type Writer = GenericDatabaseWriter<DataModel>;

const EMAIL_IN_TEXT = /[^\s<>()[\]"',;:]+@[^\s<>()[\]"',;:]+/g;

export const UNNAMED_PERSON = "Unnamed person";

// Keep every part of an address out of the result: docs/features/linear-importer.md, "Consent".
export function withoutEmails(text: string): string {
  const left = text
    .replace(EMAIL_IN_TEXT, "")
    .replace(/<\s*>|\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return left === "" ? UNNAMED_PERSON : left;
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

// Keep ids of other people out: docs/features/data-export-and-deletion.md
export function toPersonalData(person: Doc<"importedPeople">) {
  const { workspaceId, source, externalId, name, email } = person;
  const { noticeVersion, createdAt, expiresAt } = person;
  return { workspaceId, source, externalId, name, email, noticeVersion, createdAt, expiresAt };
}
