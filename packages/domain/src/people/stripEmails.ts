const EMAIL_IN_TEXT = /[^\s<>()[\]"',;:]+@[^\s<>()[\]"',;:]+/g;

// Keep every part of an address out of the result: docs/features/linear-importer.md, "Consent".
export function stripEmails(text: string): string {
  return text
    .replace(EMAIL_IN_TEXT, "")
    .replace(/<\s*>|\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
