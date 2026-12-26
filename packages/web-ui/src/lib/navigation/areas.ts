/**
 * The areas of the rail and the one place that says which area a route or a desktop location is
 * in. Pure data and functions: the rail highlights `areaOfWebPath(pathname)` on the web and
 * `areaOfDesktopKind(location.kind)` on the desktop, so the two apps cannot disagree.
 */

export const AREA_IDS = [
  "home",
  "inbox",
  "issues",
  "docs",
  "notes",
  "calendar",
  "settings",
] as const;

export type AreaId = (typeof AREA_IDS)[number];

export type AppId = "web" | "desktop";

export type AreaDef = {
  id: AreaId;
  /** The rail label and tooltip. */
  label: string;
  /** The apps whose rail shows the area. */
  apps: readonly AppId[];
  /** Settings sits in the rail's foot, beside New, Search and the account. */
  placement: "main" | "foot";
};

export const AREAS: readonly AreaDef[] = [
  { id: "home", label: "Home", apps: ["web", "desktop"], placement: "main" },
  { id: "inbox", label: "Inbox", apps: ["web", "desktop"], placement: "main" },
  { id: "issues", label: "Issues", apps: ["web", "desktop"], placement: "main" },
  { id: "docs", label: "Docs", apps: ["web", "desktop"], placement: "main" },
  { id: "notes", label: "Notes", apps: ["web", "desktop"], placement: "main" },
  { id: "calendar", label: "Calendar", apps: ["web", "desktop"], placement: "main" },
  { id: "settings", label: "Settings", apps: ["web", "desktop"], placement: "foot" },
];

/** The areas in the rail's main list for one app, in rail order. */
export function areasForApp(app: AppId): readonly AreaDef[] {
  return AREAS.filter((area) => area.placement === "main" && area.apps.includes(app));
}

/**
 * One row of the web matrix. `pattern` is a route path below `/w/$slug`: `$name` matches one
 * segment and a trailing `/*` matches anything after it, `/` included.
 */
export type WebAreaRoute = { pattern: string; area: AreaId };

/**
 * Every web route under `/w/$slug`, in answer order: the first row that matches wins. A narrow row
 * goes before the wider one that would also match it (`/settings/agents` is Issues, the rest of
 * `/settings` is Settings). The web app tests this list against its generated route tree, so a
 * route added without a row fails there.
 */
export const WEB_AREA_ROUTES: readonly WebAreaRoute[] = [
  { pattern: "/", area: "home" },
  { pattern: "/today", area: "home" },
  { pattern: "/this-week", area: "home" },
  { pattern: "/inbox", area: "inbox" },
  { pattern: "/team/$teamKey/docs", area: "docs" },
  { pattern: "/team/$teamKey/docs/*", area: "docs" },
  { pattern: "/team/$teamKey/settings", area: "settings" },
  { pattern: "/team/$teamKey/settings/*", area: "settings" },
  { pattern: "/team/$teamKey", area: "issues" },
  { pattern: "/team/$teamKey/issues", area: "issues" },
  { pattern: "/team/$teamKey/issues/*", area: "issues" },
  { pattern: "/team/$teamKey/sprints", area: "issues" },
  { pattern: "/team/$teamKey/sprints/*", area: "issues" },
  { pattern: "/docs", area: "docs" },
  { pattern: "/docs/*", area: "docs" },
  { pattern: "/notes", area: "notes" },
  { pattern: "/notes/*", area: "notes" },
  { pattern: "/calendar", area: "calendar" },
  // Issues and docs share the Trash; the rail shows it under Issues.
  { pattern: "/trash", area: "issues" },
  { pattern: "/settings/agents", area: "issues" },
  { pattern: "/settings/agents/*", area: "issues" },
  { pattern: "/settings", area: "settings" },
  { pattern: "/settings/*", area: "settings" },
  { pattern: "/preferences", area: "settings" },
  { pattern: "/workspace", area: "settings" },
  { pattern: "/teams", area: "settings" },
];

function segments(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "");
}

function matches(pattern: string, rest: readonly string[]): boolean {
  const wanted = segments(pattern);
  const wide = pattern.endsWith("/*");
  const fixed = wide ? wanted.slice(0, -1) : wanted;
  if (wide ? rest.length < fixed.length : rest.length !== fixed.length) return false;
  return fixed.every((segment, index) => segment.startsWith("$") || segment === rest[index]);
}

/**
 * The area of a web pathname (`/w/acme/team/ENG/issues`), or `null` for a path outside a
 * workspace or one the matrix has no row for. A search string or hash is ignored.
 */
export function areaOfWebPath(pathname: string): AreaId | null {
  const path = pathname.split(/[?#]/, 1)[0] ?? "";
  const parts = segments(path);
  if (parts[0] !== "w" || parts[1] === undefined) return null;
  const rest = parts.slice(2);
  return WEB_AREA_ROUTES.find((row) => matches(row.pattern, rest))?.area ?? null;
}

/**
 * The area of every desktop location kind (`DesktopLocation["kind"]`). Typed as `string` here
 * because `@rumik/web-ui` does not know the desktop's union; the desktop app tests that its union
 * and this table list the same kinds. `calendar` is the Calendar screen.
 */
export const DESKTOP_AREA_BY_KIND: Readonly<Record<string, AreaId>> = {
  home: "home",
  inbox: "inbox",
  "my-day": "home",
  "team-issues": "issues",
  "issues-empty": "issues",
  team: "issues",
  sprints: "issues",
  trash: "issues",
  docs: "docs",
  notes: "notes",
  calendar: "calendar",
  settings: "settings",
  workspace: "settings",
};

/** The area of a desktop location kind, or `null` for a kind with no row. */
export function areaOfDesktopKind(kind: string): AreaId | null {
  return Object.hasOwn(DESKTOP_AREA_BY_KIND, kind) ? (DESKTOP_AREA_BY_KIND[kind] ?? null) : null;
}
