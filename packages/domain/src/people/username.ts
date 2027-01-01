// See docs/features/workspace-and-teams.md

export const USERNAME_MAX = 32;

const USERNAME = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

const FALLBACK = "member";

export function normalizeUsername(input: string): string {
  return input.trim().replace(/^@/, "").toLowerCase();
}

export function isUsername(value: string): boolean {
  return value.length <= USERNAME_MAX && USERNAME.test(value);
}

/** The default handle of a name: `José Núñez` is `jose.nunez`. */
export function suggestUsername(displayName: string): string {
  const handle = displayName
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .slice(0, USERNAME_MAX + 1)
    .replace(/^\.+/, "")
    .slice(0, USERNAME_MAX)
    .replace(/\.+$/, "");
  return handle === "" ? FALLBACK : handle;
}

export function numberedUsername(base: string, attempt: number): string {
  if (attempt <= 1) return base;
  const suffix = String(attempt);
  return `${base.slice(0, USERNAME_MAX - suffix.length)}${suffix}`;
}

/** The marker a picked mention carries in a comment's Markdown: `[@Ana](rumik-member:<id>)`. */
export const MEMBER_SCHEME = "rumik-member:";

const PICKED = /\[[^[\]\n]*\]\(rumik-member:([^\s)]+)\)/g;
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;

// Group 1 is what comes before the `@`, group 2 the username. See docs/features/inbox.md
export const TYPED_MENTION =
  /(^|[^\p{L}\p{N}_@/.-])@([a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)(?![\p{L}\p{N}_/@])/giu;

export type CommentMentions = {
  memberIds: string[];
  usernames: string[];
  /** The body without code and without picked mentions, for a match on a name. */
  text: string;
};

export function commentMentions(body: string): CommentMentions {
  const prose = body.replace(CODE, " ");
  const memberIds = new Set<string>();
  const text = prose.replace(PICKED, (_link, id: string) => {
    memberIds.add(id);
    return " ";
  });
  const usernames = new Set<string>();
  for (const match of text.matchAll(TYPED_MENTION)) {
    const handle = (match[2] ?? "").toLowerCase();
    if (isUsername(handle)) usernames.add(handle);
  }
  return { memberIds: [...memberIds], usernames: [...usernames], text };
}
