/**
 * How a project is drawn: an icon and a color. Both are optional on the row. A project without them
 * is a cube in a color computed from its id, so it looks the same on every device.
 */

/** The icons a project may have. Stored on the row: never rename or remove one. */
export const PROJECT_ICON_IDS = [
  "cube",
  "rocket",
  "book",
  "lightbulb",
  "code",
  "terminal",
  "database",
  "bot",
  "globe",
  "phone",
  "chat",
  "radar",
  "shield",
  "zap",
  "star",
  "heart",
  "cart",
  "card",
  "dumbbell",
  "plane",
  "palette",
  "camera",
  "music",
  "gamepad",
] as const;

export type ProjectIconId = (typeof PROJECT_ICON_IDS)[number];

export const DEFAULT_PROJECT_ICON: ProjectIconId = "cube";

const AUTOMATIC_COLORS = [
  "#6C8EEF",
  "#E0AE5B",
  "#3FB984",
  "#D4825A",
  "#B58BE8",
  "#5BC0DE",
  "#E07A8A",
  "#9BC53D",
] as const;

export function isProjectIconId(value: unknown): value is ProjectIconId {
  return PROJECT_ICON_IDS.some((id) => id === value);
}

/** The color of a project that was given none: a stable function of its id. */
export function automaticProjectColor(projectId: string): string {
  let hash = 0;
  for (const char of projectId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AUTOMATIC_COLORS[hash % AUTOMATIC_COLORS.length]!;
}

export type ProjectAppearance = { icon: ProjectIconId; color: string };

/** What to draw for a project row. An icon this version does not know (a newer client's) is a cube. */
export function projectAppearance(project: {
  id: string;
  icon?: string;
  color?: string;
}): ProjectAppearance {
  return {
    icon: isProjectIconId(project.icon) ? project.icon : DEFAULT_PROJECT_ICON,
    color: project.color ?? automaticProjectColor(project.id),
  };
}
