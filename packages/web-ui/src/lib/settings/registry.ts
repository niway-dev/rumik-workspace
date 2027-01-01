/**
 * The one description of Settings both apps share: its pages, the single settings on them, the
 * words that find them and who can see each. Data and pure functions only: the sidebar, the search
 * and the page titles all read `visibleSettings`, so a setting is declared once.
 *
 * `label` and `hint` are the English defaults an app translates through `SettingsRegistryCopy`.
 * `aliases` are search words only, never shown, and hold English and Spanish together.
 */
import {
  GLOBAL_SHORTCUT_ACTIONS,
  GLOBAL_SHORTCUT_CATALOG,
  SHORTCUT_LIST,
  type GlobalShortcutSpec,
  type ShortcutApp,
} from "@rumik/domain/shortcuts";

export type SettingsApp = ShortcutApp;

export const SETTINGS_PAGE_IDS = [
  "preferences",
  "shortcuts",
  "accounts",
  "developer",
  "issues",
  "docs",
  "notes",
  "ai",
  "general",
  "members",
  "teams",
  "agents",
  "integrations",
  "usage",
  "security-log",
] as const;

export const TEAM_SETTINGS_PAGE_IDS = [
  "team-general",
  "team-members",
  "team-statuses",
  "team-labels",
  "team-projects",
  "team-sprints",
  "team-github",
] as const;

export type TeamSettingsPageId = (typeof TEAM_SETTINGS_PAGE_IDS)[number];
export type SettingsPageId = (typeof SETTINGS_PAGE_IDS)[number] | TeamSettingsPageId;

export type SettingsGroupId = "account" | "features" | "workspace" | "team";

/** `session`: the viewer is signed in. `admin`: also an owner or admin (in a team, its manager). */
export type SettingsNeeds = "none" | "session" | "admin";

/** Who a change reaches. */
export type SettingsScope = "device" | "account" | "workspace" | "team";

export type SettingsIcon =
  | "preferences"
  | "shortcuts"
  | "accounts"
  | "developer"
  | "issues"
  | "docs"
  | "notes"
  | "ai"
  | "general"
  | "members"
  | "teams"
  | "agents"
  | "integrations"
  | "usage"
  | "security-log"
  | "statuses"
  | "labels"
  | "projects"
  | "sprints"
  | "github";

export type SettingsPageDefinition = {
  id: SettingsPageId;
  group: SettingsGroupId;
  icon: SettingsIcon;
  title: string;
  description: string;
  aliases: string;
  apps: readonly SettingsApp[];
  needs: SettingsNeeds;
  /** Apps where the page's actions live on the web, so its row is marked as opening the browser. */
  opensBrowser?: readonly SettingsApp[];
  /** Only listed when the viewer is a developer (a dev build); hidden by default. */
  devOnly?: boolean;
};

export type SettingDefinition = {
  id: string;
  page: SettingsPageId;
  label: string;
  /** An app that lists the same setting under another name. */
  labels?: Readonly<Partial<Record<SettingsApp, string>>>;
  hint: string;
  aliases: string;
  scope: SettingsScope;
  /** Narrower than the page's. */
  apps?: readonly SettingsApp[];
  /** Narrower than the page's. */
  needs?: SettingsNeeds;
};

const BOTH: readonly SettingsApp[] = ["web", "desktop"];
const WEB: readonly SettingsApp[] = ["web"];
const DESKTOP: readonly SettingsApp[] = ["desktop"];

export const SETTINGS_GROUP_LABELS: Readonly<Record<SettingsGroupId, string>> = {
  account: "Account",
  features: "Features",
  workspace: "Workspace",
  team: "Teams",
};

/** Every page, in sidebar order. */
export const SETTINGS_PAGES: readonly SettingsPageDefinition[] = [
  {
    id: "preferences",
    group: "account",
    icon: "preferences",
    title: "Preferences",
    description: "How Rumik looks, reads and counts days for you.",
    aliases: "appearance account display preferencias apariencia",
    apps: BOTH,
    needs: "none",
  },
  {
    id: "shortcuts",
    group: "account",
    icon: "shortcuts",
    title: "Keyboard shortcuts",
    description: "Every key Rumik listens to, in one list.",
    aliases: "hotkeys keybindings atajos teclado",
    apps: BOTH,
    needs: "none",
  },
  {
    id: "accounts",
    group: "account",
    icon: "accounts",
    title: "Connected accounts",
    description: "Services linked to you, not to the workspace.",
    aliases: "github oauth cuentas",
    apps: BOTH,
    needs: "session",
    opensBrowser: DESKTOP,
  },
  {
    id: "developer",
    group: "account",
    icon: "developer",
    title: "Developer",
    description: "Feature flags and the onboarding replay, on dev builds only.",
    aliases: "dev debug flags feature experiment replay desarrollo banderas",
    apps: BOTH,
    needs: "none",
    devOnly: true,
  },
  {
    id: "issues",
    group: "features",
    icon: "issues",
    title: "Issues",
    description: "Branch names and keys. Statuses, labels and projects belong to each team.",
    aliases: "tickets branch incidencias",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "docs",
    group: "features",
    icon: "docs",
    title: "Docs",
    description: "Edit your docs as files, in any editor.",
    aliases: "documents markdown documentos",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "notes",
    group: "features",
    icon: "notes",
    title: "Notes",
    description: "Write notes by speaking, and record meetings.",
    aliases: "quick notes voice recording notas",
    apps: DESKTOP,
    needs: "none",
  },
  {
    id: "ai",
    group: "features",
    icon: "ai",
    title: "AI",
    description: "Runs note tools and merge proposals with your own accounts.",
    aliases: "anthropic openai gemini ollama llm inteligencia",
    apps: DESKTOP,
    needs: "none",
  },
  {
    id: "general",
    group: "workspace",
    icon: "general",
    title: "General",
    description: "The workspace’s name and defaults.",
    aliases: "workspace name",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "members",
    group: "workspace",
    icon: "members",
    title: "Members",
    description: "People in the workspace. Agents have their own page.",
    aliases: "people users roles invite miembros personas suspend",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "teams",
    group: "workspace",
    icon: "teams",
    title: "Teams",
    description: "Each team has its own statuses, labels, projects and sprints.",
    aliases: "equipos create team",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "agents",
    group: "workspace",
    icon: "agents",
    title: "Agents and keys",
    description: "Agents act as members of the workspace, each with its own API keys.",
    aliases: "api key token bot mcp cli mint agentes",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "integrations",
    group: "workspace",
    icon: "integrations",
    title: "Integrations",
    description: "Tools connected for the whole workspace.",
    aliases: "github app integraciones",
    apps: BOTH,
    needs: "admin",
    opensBrowser: DESKTOP,
  },
  {
    id: "usage",
    group: "workspace",
    icon: "usage",
    title: "Usage",
    description: "Quotas, usage and estimated cost for this workspace.",
    aliases: "quota plan billing limits uso",
    apps: BOTH,
    needs: "admin",
    opensBrowser: DESKTOP,
  },
  {
    id: "security-log",
    group: "workspace",
    icon: "security-log",
    title: "Security log",
    description: "Who changed access in this workspace, and when.",
    aliases: "audit security access events registro seguridad",
    apps: WEB,
    needs: "admin",
  },
  {
    id: "team-general",
    group: "team",
    icon: "preferences",
    title: "General",
    description: "The team’s name, key and time zone.",
    aliases: "team name",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "team-members",
    group: "team",
    icon: "members",
    title: "Members",
    description: "Who is in the team, and who leads it.",
    aliases: "people lead miembros",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "team-statuses",
    group: "team",
    icon: "statuses",
    title: "Statuses",
    description: "The steps an issue moves through, in order.",
    aliases: "workflow states columns board estados",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "team-labels",
    group: "team",
    icon: "labels",
    title: "Labels",
    description: "Tags for this team’s issues.",
    aliases: "tags colors etiquetas",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "team-projects",
    group: "team",
    icon: "projects",
    title: "Projects",
    description: "Groups of issues with one goal.",
    aliases: "proyectos epics",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "team-sprints",
    group: "team",
    icon: "sprints",
    title: "Sprints",
    description: "Unfinished issues move to the next sprint when one closes.",
    aliases: "cycles iteration rollover ciclos",
    apps: BOTH,
    needs: "session",
  },
  {
    id: "team-github",
    group: "team",
    icon: "github",
    title: "GitHub",
    description: "Which repositories and pull requests move this team’s issues.",
    aliases: "automation pull request repo",
    apps: BOTH,
    needs: "session",
  },
];

const GLOBAL_SHORTCUT_ALIASES: Readonly<Record<GlobalShortcutSpec["action"], string>> = {
  newNote: "global hotkey atajo capture",
  toggleRecord: "global hotkey voice record atajo",
  openNotes: "global hotkey atajo",
};

const kebab = (value: string): string => value.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The OS-wide shortcuts the desktop registers, from their catalog. */
const GLOBAL_SHORTCUT_SETTINGS: readonly SettingDefinition[] = GLOBAL_SHORTCUT_ACTIONS.map(
  (action) => ({
    id: `global-shortcut-${kebab(action)}`,
    page: "shortcuts",
    label: GLOBAL_SHORTCUT_CATALOG[action].label,
    hint: GLOBAL_SHORTCUT_CATALOG[action].description,
    aliases: GLOBAL_SHORTCUT_ALIASES[action],
    scope: "device",
    apps: DESKTOP,
  }),
);

/** The keys inside Rumik: what each app's command menu lists (`menuShortcuts`), from the catalog. */
const IN_APP_SHORTCUT_SETTINGS: readonly SettingDefinition[] = SHORTCUT_LIST.filter(
  (spec) => spec.menu !== undefined,
).map((spec) => ({
  id: `shortcut-${spec.id}`,
  page: "shortcuts",
  label: spec.label,
  ...(spec.labels === undefined ? {} : { labels: spec.labels }),
  hint: "",
  aliases: spec.id === "command-menu" ? "palette search atajo" : "atajo",
  scope: "device",
  apps: spec.menu,
}));

/** Every single setting, grouped by page and in the order its page draws them. */
export const SETTINGS: readonly SettingDefinition[] = [
  {
    id: "theme",
    page: "preferences",
    label: "Theme",
    hint: "System follows your operating system.",
    aliases: "dark light mode color appearance tema oscuro claro",
    scope: "device",
  },
  {
    id: "language",
    page: "preferences",
    label: "Language",
    hint: "Applies to the window and the tray menu.",
    aliases: "idioma spanish english locale",
    scope: "device",
    // The web is English only for now.
    apps: DESKTOP,
  },
  {
    id: "text-size",
    page: "preferences",
    label: "Text size",
    hint: "Issue descriptions and docs.",
    aliases: "font bigger zoom letra tamaño",
    scope: "device",
  },
  {
    id: "reading-font",
    page: "preferences",
    label: "Font",
    hint: "Issue descriptions and docs.",
    aliases: "typeface serif letra fuente",
    scope: "device",
  },
  {
    id: "app-updates",
    page: "preferences",
    label: "App updates",
    hint: "Rumik checks by itself every few hours.",
    aliases: "version upgrade release restart actualizar versión nueva",
    scope: "device",
    apps: DESKTOP,
  },
  {
    id: "time-zone",
    page: "preferences",
    label: "Time zone",
    hint: "Decides what Today and This week mean for you.",
    aliases: "timezone hora zona horaria today",
    scope: "account",
    needs: "session",
  },
  {
    id: "week-start",
    page: "preferences",
    label: "Week starts on",
    hint: "Used by This week and the calendar.",
    aliases: "calendar first day semana lunes",
    scope: "account",
    needs: "session",
  },

  ...GLOBAL_SHORTCUT_SETTINGS,
  ...IN_APP_SHORTCUT_SETTINGS,

  {
    id: "username",
    page: "accounts",
    label: "Username",
    hint: "People in this workspace mention you with @ and this name.",
    aliases: "handle mention tag at profile usuario arroba mencionar perfil nombre",
    scope: "account",
  },
  {
    id: "github-account",
    page: "accounts",
    label: "GitHub",
    hint: "Connect it so pull requests you open are credited to you.",
    aliases: "git login oauth pull request cuenta",
    scope: "account",
  },
  {
    id: "two-step-sign-in",
    page: "accounts",
    label: "Two-step sign-in",
    hint: "Ask for a code from your authenticator app when you sign in with your password.",
    aliases: "2fa mfa totp authenticator two factor security password recovery codes seguridad",
    scope: "account",
  },

  {
    id: "developer-flags",
    page: "developer",
    label: "Feature flags",
    hint: "Each flag is off or on for this device only.",
    aliases: "flag feature toggle experiment bandera función",
    scope: "device",
  },
  {
    id: "developer-onboarding",
    page: "developer",
    label: "Replay onboarding",
    hint: "Walk through the first-run flow from Welcome. Nothing is created or saved.",
    aliases: "onboarding replay walkthrough tutorial repetir bienvenida",
    scope: "device",
  },

  {
    id: "start-on-branch-copy",
    page: "issues",
    label: "Start the issue when I copy its branch name",
    hint: "Moves it to the team’s first started status.",
    aliases: "git branch rama in progress",
    scope: "account",
  },
  {
    id: "branch-template",
    page: "issues",
    label: "Branch name template",
    hint: "Uses {type}, {key} and {slug}. A name is cut at 72 characters.",
    aliases: "git rama",
    scope: "workspace",
  },
  {
    id: "issue-prefix",
    page: "issues",
    label: "Issue prefix",
    hint: "Fixed when the workspace was created.",
    aliases: "key id clave",
    scope: "workspace",
  },
  {
    id: "team-workflow-links",
    page: "issues",
    label: "Statuses, labels and projects",
    hint: "Open a team to change them.",
    aliases: "workflow estados etiquetas",
    scope: "workspace",
  },

  {
    id: "mirror-folder",
    page: "docs",
    label: "Mirror folder",
    hint: "An existing folder. Docs appear under workspace/, teams/ and drafts/.",
    aliases: "md files sync carpeta markdown",
    scope: "device",
    apps: DESKTOP,
  },
  {
    id: "mirror-sync",
    page: "docs",
    label: "Sync",
    hint: "A file you edit becomes an edit in your private draft.",
    aliases: "mirror export sincronizar",
    scope: "device",
    apps: DESKTOP,
  },
  {
    id: "rumik-cli",
    page: "docs",
    label: "Rumik CLI",
    hint: "Gives an agent your issues and docs through the API instead of these files.",
    aliases: "terminal npm agent command line",
    scope: "device",
  },

  {
    id: "dictation",
    page: "notes",
    label: "Dictation",
    hint: "Speech is recognized on this computer.",
    aliases: "voice speech microphone dictado voz",
    scope: "device",
  },
  {
    id: "speech-model",
    page: "notes",
    label: "Speech model",
    hint: "About 670 MB, downloaded once.",
    aliases: "download parakeet whisper modelo",
    scope: "device",
  },
  {
    id: "microphone",
    page: "notes",
    label: "Microphone access",
    hint: "",
    aliases: "permission mic micrófono permiso",
    scope: "device",
  },
  {
    id: "silence-auto-stop",
    page: "notes",
    label: "Auto-stop",
    hint: "The warning appears either way. With this off, nothing stops by itself.",
    aliases: "silence limit timeout silencio",
    scope: "device",
  },
  {
    id: "save-audio",
    page: "notes",
    label: "Save audio on this device",
    hint: "Never uploaded. An indicator stays on while audio is being saved.",
    aliases: "recording ogg grabar",
    scope: "device",
  },
  {
    id: "audio-retention",
    page: "notes",
    label: "Keep saved audio",
    hint: "The text stays after the audio is deleted.",
    aliases: "retention delete expire borrar",
    scope: "device",
  },
  {
    id: "meeting-mode",
    page: "notes",
    label: "Meeting mode",
    hint: "Records your microphone and this computer’s sound, and labels who spoke: Me and Them.",
    aliases: "call record reunion transcribe",
    scope: "device",
  },
  {
    id: "recording-consent",
    page: "notes",
    label: "Recording consent",
    hint: "Tell everyone in the meeting that you are transcribing it. You are asked to confirm this when you turn meeting mode on.",
    aliases: "privacy permission",
    scope: "device",
  },

  {
    id: "ai-providers",
    page: "ai",
    label: "Providers",
    hint: "Your own key, or a model on this computer.",
    aliases: "anthropic openai gemini ollama claude api key llm model",
    scope: "device",
  },
  {
    id: "claude-binary",
    page: "ai",
    label: "Claude binary",
    hint: "Proposes a merge when your offline edit conflicts with your team’s. Nothing is saved until you accept.",
    aliases: "cli conflict resolve",
    scope: "device",
  },

  {
    id: "workspace-name",
    page: "general",
    label: "Name",
    hint: "",
    aliases: "rename nombre",
    scope: "workspace",
  },
  {
    id: "workspace-url",
    page: "general",
    label: "URL",
    hint: "Fixed when the workspace was created.",
    aliases: "slug address",
    scope: "workspace",
  },
  {
    id: "workspace-time-zone",
    page: "general",
    label: "Time zone",
    hint: "For schedules, and for members who have not chosen their own.",
    aliases: "timezone hora zona horaria",
    scope: "workspace",
  },

  {
    id: "people",
    page: "members",
    label: "People",
    hint: "Roles, teams and access.",
    aliases: "members users roles suspend miembros personas",
    scope: "workspace",
  },
  {
    id: "invitations",
    page: "members",
    label: "Pending invitations",
    hint: "",
    aliases: "invite invitation email invitar pending",
    scope: "workspace",
    needs: "admin",
  },

  {
    id: "team-list",
    page: "teams",
    label: "Teams",
    hint: "",
    aliases: "equipos create team",
    scope: "workspace",
  },

  {
    id: "agent-list",
    page: "agents",
    label: "Agents",
    hint: "",
    aliases: "api key token bot mcp cli mint agentes",
    scope: "account",
  },

  {
    id: "github-app",
    page: "integrations",
    label: "GitHub App",
    hint: "Links pull requests that name an issue key.",
    aliases: "git pull request install organization",
    scope: "workspace",
  },
  {
    id: "github-repositories",
    page: "integrations",
    label: "Repositories and rules",
    hint: "Every connected repository counts. A team can limit its own and edit its rules.",
    aliases: "repo automation",
    scope: "workspace",
  },

  {
    id: "usage-agent-writes",
    page: "usage",
    label: "Agent writes",
    hint: "",
    aliases: "quota limit budget cuota",
    scope: "workspace",
  },
  {
    id: "usage-storage",
    page: "usage",
    label: "File storage",
    hint: "",
    aliases: "quota limit files plan espacio",
    scope: "workspace",
  },
  {
    id: "security-log-events",
    page: "security-log",
    label: "Logged events",
    hint: "Access changes, newest first.",
    aliases: "audit history activity registro eventos",
    scope: "workspace",
  },

  {
    id: "team-name",
    page: "team-general",
    label: "Name",
    hint: "",
    aliases: "rename nombre",
    scope: "team",
  },
  {
    id: "team-key",
    page: "team-general",
    label: "Key",
    hint: "Short name shown next to the team.",
    aliases: "identifier clave",
    scope: "team",
  },
  {
    id: "team-description",
    page: "team-general",
    label: "Description",
    hint: "Members see it on the team’s overview.",
    aliases: "about descripción",
    scope: "team",
  },
  {
    id: "team-time-zone",
    page: "team-general",
    label: "Time zone",
    hint: "Sprints start and end at midnight in this zone.",
    aliases: "timezone hora zona horaria sprint",
    scope: "team",
  },
  {
    id: "team-people",
    page: "team-members",
    label: "In the team",
    hint: "",
    aliases: "people lead miembros",
    scope: "team",
  },
  {
    id: "team-join-requests",
    page: "team-members",
    label: "Requests to join",
    hint: "",
    aliases: "join request pending approve",
    scope: "team",
    needs: "admin",
  },
  {
    id: "status-workflow",
    page: "team-statuses",
    label: "Workflow",
    hint: "",
    aliases: "todo in progress done backlog estados",
    scope: "team",
  },
  {
    id: "label-list",
    page: "team-labels",
    label: "Labels",
    hint: "",
    aliases: "bug tags etiquetas",
    scope: "team",
  },
  {
    id: "project-list",
    page: "team-projects",
    label: "Projects",
    hint: "",
    aliases: "proyectos epics",
    scope: "team",
  },
  {
    id: "sprint-close",
    page: "team-sprints",
    label: "Closes at midnight",
    hint: "In the team’s time zone.",
    aliases: "time zone timezone rollover cycle end hora",
    scope: "team",
  },
  {
    id: "sprint-list",
    page: "team-sprints",
    label: "Sprints",
    hint: "",
    aliases: "cycles iteration ciclos",
    scope: "team",
  },
  {
    id: "team-repositories",
    page: "team-github",
    label: "Repositories",
    hint: "",
    aliases: "repository link repo",
    scope: "team",
  },
  {
    id: "team-git-rules",
    page: "team-github",
    label: "Rules",
    hint: "",
    aliases: "automation rule pr done",
    scope: "team",
  },
];

export type SettingsRole = "owner" | "admin" | "member";

export type SettingsTeam = {
  id: string;
  key: string;
  name: string;
  canManage: boolean;
  isMember: boolean;
};

/** Translations of the registry's English text. A missing entry keeps the English. */
export type SettingsRegistryCopy = {
  groups?: Partial<Record<SettingsGroupId, string>>;
  pages?: Partial<Record<SettingsPageId, { title?: string; description?: string }>>;
  settings?: Readonly<Record<string, { label?: string; hint?: string }>>;
};

export type SettingsViewer = {
  app: SettingsApp;
  signedIn: boolean;
  /** The workspace role; `null` while unknown or signed out. */
  role: SettingsRole | null;
  /** Every team the app knows. Only those the viewer is in or manages are listed. */
  teams: readonly SettingsTeam[];
  /** Whether the app is a dev build; dev-only pages stay hidden unless true. */
  developer?: boolean;
  copy?: SettingsRegistryCopy;
};

export type VisibleSetting = {
  id: string;
  label: string;
  hint: string;
  aliases: string;
  scope: SettingsScope;
};

export type VisibleSettingsPage = {
  id: SettingsPageId;
  group: SettingsGroupId;
  icon: SettingsIcon;
  title: string;
  description: string;
  aliases: string;
  opensBrowser: boolean;
  settings: readonly VisibleSetting[];
};

export type VisibleSettingsTeam = SettingsTeam & { pages: readonly VisibleSettingsPage[] };

export type VisibleSettings = {
  groups: Readonly<Record<SettingsGroupId, string>>;
  /** Account, Features and Workspace pages, in sidebar order. */
  pages: readonly VisibleSettingsPage[];
  teams: readonly VisibleSettingsTeam[];
};

/** A place in Settings: a page, the team of a team page, and optionally one of its rows. */
export type SettingsTarget = {
  page: SettingsPageId;
  teamId?: string;
  settingId?: string;
};

export function isSettingsPageId(value: unknown): value is SettingsPageId {
  return SETTINGS_PAGES.some((page) => page.id === value);
}

export function isTeamSettingsPageId(value: unknown): value is TeamSettingsPageId {
  return (TEAM_SETTINGS_PAGE_IDS as readonly unknown[]).includes(value);
}

/** A setting's English label and hint, for a view that draws its row. */
export function settingDefaults(id: string): { label: string; hint: string } {
  const setting = SETTINGS.find((entry) => entry.id === id);
  return { label: setting?.label ?? "", hint: setting?.hint ?? "" };
}

/** What this viewer can open, in the app's language. */
export function visibleSettings(viewer: SettingsViewer): VisibleSettings {
  const { app, signedIn, role, developer, copy } = viewer;
  const isAdmin = role === "owner" || role === "admin";

  const allows = (needs: SettingsNeeds, admin: boolean): boolean =>
    needs === "none" || (signedIn && (needs === "session" || admin));

  const build = (team: SettingsTeam | null): VisibleSettingsPage[] => {
    const admin = team === null ? isAdmin : team.canManage;
    return SETTINGS_PAGES.filter(
      (page) =>
        (page.group === "team") === (team !== null) &&
        page.apps.includes(app) &&
        (page.devOnly !== true || developer === true) &&
        allows(page.needs, admin),
    ).map((page) => ({
      id: page.id,
      group: page.group,
      icon: page.icon,
      title: copy?.pages?.[page.id]?.title ?? page.title,
      description: copy?.pages?.[page.id]?.description ?? page.description,
      aliases: page.aliases,
      opensBrowser: page.opensBrowser?.includes(app) ?? false,
      settings: SETTINGS.filter(
        (setting) =>
          setting.page === page.id &&
          (setting.apps?.includes(app) ?? true) &&
          allows(setting.needs ?? page.needs, admin),
      ).map((setting) => ({
        id: setting.id,
        label: copy?.settings?.[setting.id]?.label ?? setting.labels?.[app] ?? setting.label,
        hint: copy?.settings?.[setting.id]?.hint ?? setting.hint,
        aliases: setting.aliases,
        scope: setting.scope,
      })),
    }));
  };

  return {
    groups: { ...SETTINGS_GROUP_LABELS, ...copy?.groups },
    pages: build(null),
    teams: signedIn
      ? viewer.teams
          .filter((team) => team.isMember || team.canManage)
          .map((team) => ({ ...team, pages: build(team) }))
      : [],
  };
}

/** The page a target names, when this viewer can open it. */
export function findSettingsPage(
  visible: VisibleSettings,
  target: Pick<SettingsTarget, "page" | "teamId">,
): { page: VisibleSettingsPage; team: VisibleSettingsTeam | null } | null {
  const team = isTeamSettingsPageId(target.page)
    ? visible.teams.find((candidate) => candidate.id === target.teamId)
    : null;
  if (team === undefined) return null;
  const page = (team?.pages ?? visible.pages).find((candidate) => candidate.id === target.page);
  return page === undefined ? null : { page, team };
}
