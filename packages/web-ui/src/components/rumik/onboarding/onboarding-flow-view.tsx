import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ChecklistItemId, GettingStartedPatch } from "@rumik/domain/onboarding";
import { newLogicalId } from "@rumik/domain/scope";
import { motion } from "@rumik/tokens/motion.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

import type { AppId } from "../../../lib/navigation/areas";
import { Button } from "../../ui/button";
import { RumikMark } from "../rumik-mark";
import {
  isIssuePrefix,
  isSlug,
  isUppercaseKey,
  keyFromName,
  prefixFromName,
  slugFromName,
} from "./derive";
import { FlowMobileHeader, FlowRail } from "./flow-rail";
import {
  CREATE_STEP,
  SKIP_ITEM,
  STEP_COPY,
  STEP_IDS,
  STEPS_BEFORE_CREATE,
  canSkip,
  countSkipped,
  needsWorkspace,
  onboardingShortcuts,
  primaryLabel,
  resumedRecords,
  stepIndex,
  type OnboardingShortcutId,
  type StepId,
  type StepRecords,
} from "./flow-model";
import {
  duplicateInviteIds,
  hasEmail,
  rowId,
  type CreatedWorkspace,
  type DraftStage,
  type FieldIssue,
  type FlowDraft,
  type InviteRow,
  type TeamRow,
} from "./flow-state";
import { ICONS, Icon, Keys, ui } from "./flow-ui";
import { StepForm, type OnboardingGithubSetup } from "./step-forms";
import { StepPreview } from "./step-previews";

/* Phones stack the columns and scroll the page; wider windows fill the height and scroll inside. */
const PHONE = "@media (max-width: 760px)";
/* No room for the step rail: the phone header takes its place over the form and the preview.
   The fraction leaves no gap after PHONE when browser zoom makes the width fractional. */
const NARROW = "@media (min-width: 760.02px) and (max-width: 899px)";

/* Nothing in these forms takes focus, and WebKit does not focus a scroll box by itself: without a
   tab stop the keyboard could not scroll them. */
const READ_ONLY_STEPS: ReadonlySet<StepId> = new Set(["docs", "done"]);

const styles = stylex.create({
  page: {
    backgroundColor: v5.bg,
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    fontFamily: v5.fontUi,
    fontSize: typeScale.ui,
    height: { default: "100svh", [PHONE]: "auto" },
    lineHeight: 1.5,
    minHeight: { default: 0, [PHONE]: "100svh" },
    overflowY: { default: "auto", [PHONE]: "visible" },
  },
  header: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexShrink: 0,
    flexWrap: "wrap",
    gap: "4px 12px",
    minHeight: "48px",
    paddingBlock: "6px",
    paddingInline: "clamp(16px, 2vw, 22px)",
  },
  brand: { alignItems: "center", display: "flex", gap: "9px", whiteSpace: "nowrap" },
  brandName: { fontSize: typeScale.body, fontWeight: 600, letterSpacing: "-0.01em" },
  divider: {
    backgroundColor: v5.line2,
    display: { default: "block", [PHONE]: "none" },
    height: "16px",
    width: "1px",
  },
  context: {
    color: v5.ink2,
    display: { default: "inline", [PHONE]: "none" },
    fontSize: typeScale.ui,
  },
  grow: { flexGrow: 1 },
  account: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "4px 10px" },
  signedIn: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    maxWidth: "min(320px, 60vw)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  email: { color: v5.ink2 },
  back: {
    backgroundColor: "transparent",
    borderWidth: 0,
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    padding: 0,
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
  pageFill: {
    height: "100%",
    minHeight: 0,
    overflowY: "auto",
  },
  bar: { backgroundColor: v5.line, flexShrink: 0, height: "2px" },
  fill: {
    backgroundColor: v5Accent.acc,
    height: "100%",
    transitionDuration: { default: "0.4s", [motion.reducedMotion]: "0s" },
    transitionProperty: "width",
    transitionTimingFunction: "cubic-bezier(.2,.7,.2,1)",
  },
  body: {
    display: "grid",
    flexBasis: { default: 0, [PHONE]: "auto" },
    flexGrow: 1,
    flexShrink: { default: 1, [PHONE]: 0 },
    gridTemplateColumns: {
      default: "200px clamp(352px, 33vw, 400px) minmax(0, 1fr)",
      [NARROW]: "clamp(352px, 46vw, 400px) minmax(0, 1fr)",
      [PHONE]: "minmax(0, 1fr)",
    },
    gridTemplateRows: {
      default: "minmax(0, 1fr)",
      [NARROW]: "auto minmax(0, 1fr)",
      [PHONE]: "auto",
    },
    // Below this the page scrolls, so a very short window never squeezes the form to nothing.
    minHeight: { default: "420px", [PHONE]: 0 },
  },
  formCol: {
    borderRightColor: v5.line,
    borderRightStyle: "solid",
    borderRightWidth: { default: "1px", [PHONE]: "0" },
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
  },
  form: { display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0 },
  fields: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    gap: "20px",
    minHeight: 0,
    outlineColor: v5Accent.acc,
    outlineOffset: "-2px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    overflowY: { default: "auto", [PHONE]: "visible" },
    paddingBlock: "24px 20px",
    paddingInline: { default: "24px", [PHONE]: "16px" },
  },
  head: { display: "flex", flexDirection: "column", gap: "8px" },
  capRow: { alignItems: "center", display: "flex", gap: "8px" },
  optional: { fontSize: typeScale.caption, height: "18px" },
  title: {
    color: v5.ink,
    fontSize: typeScale.h1,
    fontWeight: 600,
    letterSpacing: "-0.025em",
    lineHeight: 1.15,
    margin: 0,
    textWrap: "balance",
  },
  lead: { color: v5.ink2, fontSize: typeScale.ui, lineHeight: 1.6, margin: 0 },
  footer: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexShrink: 0,
    flexWrap: "wrap",
    gap: "8px",
    paddingBlock: "12px",
    // The ghost Back button has its own 12 px inset, so its text lines up with the fields.
    paddingInlineEnd: { default: "24px", [PHONE]: "16px" },
    paddingInlineStart: { default: "12px", [PHONE]: "4px" },
  },
  advance: { display: "flex", gap: "4px", marginInlineStart: "auto" },
  hint: {
    color: v5.ink3,
    display: { default: "flex", [PHONE]: "none", "@media (max-height: 759px)": "none" },
    flexBasis: "100%",
    fontSize: typeScale.small,
    gap: "6px",
    justifyContent: "flex-end",
  },
});

/** The step that owns each field a server error can name. */
const FIELD_STEP: Record<string, StepId> = { slug: "workspace", key: "teams" };

const NEXT_STAGE: Record<DraftStage, DraftStage> = {
  live: "draft",
  draft: "review",
  review: "published",
  published: "live",
};

export type OnboardingWorkspace = {
  workspaceId: string;
  slug: string;
  name: string;
  issuePrefix: string;
  timezone: string;
  me: { displayName: string };
};

export type OnboardingTeam = { teamId: string; name: string; key: string };

export type OnboardingActions = {
  createWorkspace(input: {
    name: string;
    slug: string;
    issuePrefix: string;
    timezone: string;
    displayName: string;
    firstTeam: { name: string; key: string };
  }): Promise<{ workspaceId: string; slug: string }>;
  createTeam(input: { workspaceId: string; name: string; key: string }): Promise<unknown>;
  createInvitation(input: {
    workspaceId: string;
    email: string;
    role: "member" | "admin";
    teamIds: string[];
  }): Promise<{ token: string }>;
  updateGettingStarted(input: {
    workspaceId: string;
    operationId: string;
    gettingStarted: GettingStartedPatch;
  }): Promise<unknown>;
};

export type OnboardingErrorInfo = { message: string; field?: string };

export type OnboardingFlowViewProps = {
  /** The signed-in person's name, the default for "Your name". */
  sessionName?: string;
  /** The signed-in account, shown in the header so a wrong account is easy to spot. */
  email?: string;
  /** Ends the session; it rejects when that fails and resolves `false` when cancelled. */
  onSignOut?: () => Promise<unknown>;
  /** The person already has a workspace: this is an extra one, and a way back is offered. */
  hasWorkspaces?: boolean;
  /** `?step=`: the step to resume on. Only steps after the workspace exists are honored. */
  step?: StepId;
  /** The app the flow runs in: desktop adapts links, shortcuts and the keyboard lesson. */
  app?: AppId;
  /** The host shown in the preview URL, like `app.rumik.dev`. */
  host: string;
  /** The web base URL, used for preview URLs and desktop's copyable settings links. */
  webUrl: string;
  /** The Convex site URL the CLI and MCP snippets point at. */
  siteUrl: string;
  /** Builds the v2 invite link for a token from the active deployment's validated origin. */
  inviteLinkForToken: (token: string) => string;
  /** The workspace the URL names, once loaded; `undefined` while loading or not resuming. */
  resumeWorkspace?: OnboardingWorkspace | null;
  /** The teams of the current workspace, once loaded. */
  teams?: readonly OnboardingTeam[];
  /** The deployment's GitHub App state for the GitHub step; `undefined` while unknown. */
  githubSetup?: OnboardingGithubSetup;
  actions: OnboardingActions;
  /** Shows a non-field error; the app owns the presentation (toast on web, notice on desktop). */
  onNotify: (message: string) => void;
  /** Maps a thrown error to its message and optional field the server named. */
  describeError?: (error: unknown) => OnboardingErrorInfo;
  /** Moves the flow to a step after the workspace exists; the app owns the URL or state. */
  onNavigateStep: (workspaceSlug: string, step: StepId, workspaceId?: string) => void;
  /** Done → Open your workspace. */
  onComplete: (workspace: { workspaceId: string; slug: string }) => void;
  /** Back to the existing workspaces, when `hasWorkspaces`. */
  onBackToWorkspaces?: () => void;
  /**
   * Reports whether the flow holds anything worth keeping: the person left the welcome step,
   * created a workspace or has a request in flight. The draft lives in this view, so an app that
   * may discard the flow (desktop yields to an invited workspace) needs this signal.
   */
  onTouchedChange?: (touched: boolean) => void;
};

const defaultDescribeError = (error: unknown): OnboardingErrorInfo => ({
  message: error instanceof Error ? error.message : "Something went wrong. Try again.",
});

function initialDraft(sessionName: string, timezone: string): FlowDraft {
  return {
    displayName: sessionName,
    role: null,
    name: "",
    slug: "",
    slugEdited: false,
    issuePrefix: "",
    prefixEdited: false,
    timezone,
    teams: [{ id: rowId(), name: "Core", key: keyFromName("Core"), keyEdited: false }],
    invites: [{ id: rowId(), email: "", role: "member" }],
    source: "agent",
    draftStage: "live",
    scopes: ["read", "drafts:write", "lease"],
    snippet: "mcp",
    learned: [],
    lastShortcut: null,
  };
}

/**
 * The presentational first-run flow: eleven steps, a rail, a form column and a live preview.
 * Steps 1 to 3 create the workspace; the rest run against it. The app adapter owns the queries,
 * mutations, navigation and URL/state resume, so this component works on web and desktop alike.
 */
export function OnboardingFlowView({
  sessionName = "",
  email,
  onSignOut,
  hasWorkspaces = false,
  step: resumeStep,
  app = "web",
  host,
  webUrl,
  siteUrl,
  inviteLinkForToken,
  resumeWorkspace,
  teams,
  githubSetup,
  actions,
  onNotify,
  describeError = defaultDescribeError,
  onNavigateStep,
  onComplete,
  onBackToWorkspaces,
  onTouchedChange,
}: OnboardingFlowViewProps) {
  const {
    createWorkspace,
    createTeam,
    createInvitation,
    updateGettingStarted: updatePrefs,
  } = actions;

  const [deviceZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [draft, setDraft] = useState(() => initialDraft(sessionName, deviceZone));
  const [current, setCurrent] = useState<StepId>("welcome");
  const [records, setRecords] = useState<StepRecords>({});
  const [created, setCreated] = useState<CreatedWorkspace | null>(null);
  const [issue, setIssue] = useState<FieldIssue | null>(null);
  const [busy, setBusy] = useState(false);
  const [linksBusy, setLinksBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [replayKey, setReplayKey] = useState(0);
  const keysWritten = useRef(false);
  // Set synchronously, so a second Enter before React re-renders cannot create twice.
  const inFlight = useRef(false);
  const fieldsRef = useRef<HTMLDivElement>(null);
  // A reload loses the skips made before it: the done step then stops claiming every step is done.
  const [wasResumed, setWasResumed] = useState(false);

  const touched = current !== "welcome" || created !== null || busy;
  // The fields' scroll box outlives a step, so the next one would open halfway down.
  useEffect(() => {
    if (fieldsRef.current !== null) fieldsRef.current.scrollTop = 0;
  }, [current]);
  useEffect(() => {
    onTouchedChange?.(touched);
  }, [touched, onTouchedChange]);

  const set = (patch: Partial<FlowDraft>) => setDraft((prev) => ({ ...prev, ...patch }));

  // The session loads after the first paint. Fill the name once it arrives, never over a typed one.
  useEffect(() => {
    setDraft((prev) => (prev.displayName ? prev : { ...prev, displayName: sessionName }));
  }, [sessionName]);

  // Resume: the app adapter loaded the workspace the URL names and its teams.
  const workspaceId = created?.workspaceId ?? resumeWorkspace?.workspaceId;

  // It waits for both answers, which can land in either order: the teams seed the flow once.
  useEffect(() => {
    if (created !== null || resumeWorkspace == null || teams === undefined) return;
    const step = resumeStep && needsWorkspace(resumeStep) ? resumeStep : "invite";
    const rows = teams.map((t) => ({ teamId: t.teamId, name: t.name, key: t.key }));
    setCreated({
      workspaceId: resumeWorkspace.workspaceId,
      slug: resumeWorkspace.slug,
      name: resumeWorkspace.name,
      teams: rows,
    });
    setDraft((prev) => ({
      ...prev,
      displayName: resumeWorkspace.me.displayName || prev.displayName,
      name: resumeWorkspace.name,
      slug: resumeWorkspace.slug,
      issuePrefix: resumeWorkspace.issuePrefix,
      timezone: resumeWorkspace.timezone,
      teams: rows.map((t) => ({ id: rowId(), name: t.name, key: t.key, keyEdited: true })),
    }));
    setWasResumed(true);
    setRecords(resumedRecords(step, []));
    setCurrent(step);
  }, [created, resumeWorkspace, resumeStep, teams]);

  // Keep the server's teams on the created workspace: invitations need their ids. Keyed on each
  // team's id, key and name, so a new array with the same teams changes nothing.
  const teamsKey = teams?.map((t) => `${t.teamId}:${t.key}:${t.name}`).join("|");
  useEffect(() => {
    if (teams === undefined) return;
    const rows = teams.map((t) => ({ teamId: t.teamId, name: t.name, key: t.key }));
    setCreated((prev) => (prev === null ? prev : { ...prev, teams: rows }));
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `teamsKey` stands for `teams`.
  }, [teamsKey]);

  const clearIssue = (field: string) => setIssue((prev) => (prev?.field === field ? null : prev));

  const onName = (name: string) => {
    setDraft((prev) => ({
      ...prev,
      name,
      slug: prev.slugEdited ? prev.slug : slugFromName(name),
      issuePrefix: prev.prefixEdited ? prev.issuePrefix : prefixFromName(name),
    }));
    if (!draft.slugEdited) clearIssue("slug");
  };
  const onSlug = (slug: string) => {
    set({ slug, slugEdited: true });
    clearIssue("slug");
  };
  const onPrefix = (issuePrefix: string) => set({ issuePrefix, prefixEdited: true });
  const onTeam = (id: string, patch: Partial<TeamRow>) => {
    setDraft((prev) => ({
      ...prev,
      teams: prev.teams.map((row) => {
        if (row.id !== id) return row;
        const next = { ...row, ...patch };
        if (patch.name !== undefined && !next.keyEdited) next.key = keyFromName(patch.name);
        return next;
      }),
    }));
    clearIssue("key");
  };
  const onAddTeam = (name: string, key: string) =>
    setDraft((prev) => ({
      ...prev,
      teams: [...prev.teams, { id: rowId(), name, key, keyEdited: key !== "" }],
    }));
  const onRemoveTeam = (id: string) =>
    setDraft((prev) => ({ ...prev, teams: prev.teams.filter((row) => row.id !== id) }));
  const onInvite = (id: string, patch: Partial<InviteRow>) =>
    setDraft((prev) => ({
      ...prev,
      invites: prev.invites.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    }));
  const onAddInvite = () =>
    setDraft((prev) => ({
      ...prev,
      invites: [...prev.invites, { id: rowId(), email: "", role: "member" }],
    }));
  const onRemoveInvite = (id: string) =>
    setDraft((prev) => ({
      ...prev,
      invites: prev.invites.length > 1 ? prev.invites.filter((row) => row.id !== id) : prev.invites,
    }));

  /** Getting started is best effort here: a failed write never blocks the flow. */
  const writeProgress = (patch: GettingStartedPatch) => {
    if (!workspaceId) return;
    void updatePrefs({ workspaceId, operationId: newLogicalId(), gettingStarted: patch }).catch(
      () => undefined,
    );
  };

  const onShortcut = (id: OnboardingShortcutId) => {
    setDraft((prev) => ({
      ...prev,
      learned: prev.learned.includes(id) ? prev.learned : [...prev.learned, id],
      lastShortcut: id,
    }));
  };

  // Learning every shortcut finishes the keys item once; the write stays out of the state updater.
  const learnedAll = draft.learned.length === onboardingShortcuts(app).length;
  useEffect(() => {
    if (!learnedAll || keysWritten.current) return;
    keysWritten.current = true;
    writeProgress({ done: ["keys"] });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `writeProgress` only reads the workspace id.
  }, [learnedAll]);

  const onDraftAction = (to?: DraftStage) =>
    setDraft((prev) => ({ ...prev, draftStage: to ?? NEXT_STAGE[prev.draftStage] }));

  const firstTeamId = () => {
    const key = draft.teams[0]?.key;
    const rows = created?.teams ?? [];
    return (rows.find((row) => row.key === key) ?? rows[0])?.teamId;
  };

  /** Creates the invitations not created yet; resolves false when one failed. */
  const createLinks = async (): Promise<boolean> => {
    const teamId = firstTeamId();
    if (!workspaceId || teamId === undefined) {
      onNotify("Your teams are still loading. Try again in a moment.");
      return false;
    }
    if (siteUrl === "") {
      onNotify(
        "This workspace has no site address configured, so invitation links cannot be created. Invite people later from the workspace's web app.",
      );
      return false;
    }
    const repeated = duplicateInviteIds(draft.invites);
    if (repeated.size > 0) {
      onNotify("An email is listed twice. Remove one row: a second link replaces the first.");
      return false;
    }
    const pending = draft.invites.filter((row) => hasEmail(row) && row.link === undefined);
    if (pending.length === 0) return true;
    try {
      // Fail before creating any invitation if the deployment origin cannot build a v2 link.
      inviteLinkForToken("0".repeat(43));
    } catch (error) {
      onNotify(describeError(error).message);
      return false;
    }
    setLinksBusy(true);
    let ok = true;
    for (const row of pending) {
      try {
        const result = await createInvitation({
          workspaceId,
          email: row.email.trim(),
          role: row.role,
          teamIds: [teamId],
        });
        onInvite(row.id, { link: inviteLinkForToken(result.token) });
      } catch (error) {
        ok = false;
        onNotify(`${row.email}: ${describeError(error).message}`);
      }
    }
    setLinksBusy(false);
    if (ok) writeProgress({ done: ["invite"] });
    return ok;
  };

  const goTo = (step: StepId) => {
    setCurrent(step);
    setIssue((prev) => (prev !== null && FIELD_STEP[prev.field] === step ? prev : null));
    if (created !== null && needsWorkspace(step)) {
      onNavigateStep(created.slug, step, created.workspaceId);
    }
  };

  const advance = (record: "done" | "skipped" = "done") => {
    setRecords((prev) => ({ ...prev, [current]: record }));
    const next = STEP_IDS[stepIndex(current) + 1];
    if (next !== undefined) goTo(next);
  };

  /**
   * The seed is what turns Getting started on for this member, so unlike later writes it is retried
   * once and a second failure is said, not swallowed.
   */
  const seedProgress = async (id: NonNullable<typeof workspaceId>, patch: GettingStartedPatch) => {
    const send = () =>
      updatePrefs({ workspaceId: id, operationId: newLogicalId(), gettingStarted: patch });
    try {
      await send();
    } catch {
      try {
        await send();
      } catch {
        onNotify("Getting started could not be saved. Your workspace is ready all the same.");
      }
    }
  };

  const create = async () => {
    setBusy(true);
    setIssue(null);
    const [first, ...extra] = draft.teams;
    try {
      const result = await createWorkspace({
        name: draft.name.trim(),
        slug: draft.slug,
        issuePrefix: draft.issuePrefix,
        timezone: draft.timezone,
        displayName: draft.displayName.trim(),
        firstTeam: { name: first!.name.trim(), key: first!.key },
      });
      for (const row of extra) {
        try {
          await createTeam({
            workspaceId: result.workspaceId,
            name: row.name.trim(),
            key: row.key,
          });
        } catch (error) {
          onNotify(
            `Team ${row.key}: ${describeError(error).message} Add it later from the Workspace page.`,
          );
        }
      }
      const done: ChecklistItemId[] = ["workspace", "teams"];
      void seedProgress(result.workspaceId, {
        ...(draft.role ? { role: draft.role } : {}),
        done,
      });
      // Keep teams a live query may already have delivered while extra teams were still being
      // created; its key may not change afterwards, so an empty list here would never heal.
      const knownTeams = (teams ?? []).map((t) => ({
        teamId: t.teamId,
        name: t.name,
        key: t.key,
      }));
      setCreated({
        workspaceId: result.workspaceId,
        slug: result.slug,
        name: draft.name.trim(),
        teams: knownTeams,
      });
      setRecords((prev) => ({ ...prev, teams: "done" }));
      setCurrent("invite");
      onNavigateStep(result.slug, "invite", result.workspaceId);
    } catch (error) {
      const info = describeError(error);
      const field = info.field;
      const owner = field === undefined ? undefined : FIELD_STEP[field];
      if (field !== undefined && owner !== undefined) {
        // Jump back to the step that owns the field and say it there, not in a toast.
        setIssue({ field, message: info.message });
        setCurrent(owner);
      } else {
        onNotify(info.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const hasInvites = draft.invites.some(hasEmail);
  const pendingInvites = draft.invites.filter(
    (row) => hasEmail(row) && row.link === undefined,
  ).length;

  const stepValid = (step: StepId): boolean => {
    switch (step) {
      case "welcome":
        return draft.displayName.trim() !== "";
      case "workspace":
        return (
          draft.name.trim() !== "" &&
          isSlug(draft.slug) &&
          isIssuePrefix(draft.issuePrefix) &&
          draft.timezone !== ""
        );
      case "teams": {
        const keys = draft.teams.map((row) => row.key);
        return (
          draft.teams.length > 0 &&
          draft.teams.every((row) => row.name.trim() !== "" && isUppercaseKey(row.key)) &&
          new Set(keys).size === keys.length
        );
      }
      case "invite":
        return duplicateInviteIds(draft.invites).size === 0;
      default:
        return true;
    }
  };
  const valid = stepValid(current);

  const primary = async () => {
    if (busy || linksBusy || !valid || inFlight.current) return;
    if (current === CREATE_STEP && created === null) {
      // The rail can jump here from a step that is still empty; send the member back to it.
      const unfinished = STEPS_BEFORE_CREATE.find((id) => !stepValid(id));
      if (unfinished !== undefined && unfinished !== current) {
        onNotify(`Finish "${STEP_COPY[unfinished].label}" first.`);
        return goTo(unfinished);
      }
      inFlight.current = true;
      return void create().finally(() => {
        inFlight.current = false;
      });
    }
    if (current === "invite") {
      if (!hasInvites) {
        writeProgress({ skipped: ["invite"] });
        return advance("skipped");
      }
      // New links stay on screen to be copied; the next press continues.
      if (pendingInvites > 0) return void createLinks();
      return advance();
    }
    if (current === "done") {
      if (created !== null) onComplete({ workspaceId: created.workspaceId, slug: created.slug });
      return;
    }
    advance();
  };

  const skip = () => {
    const item = SKIP_ITEM[current];
    if (item !== undefined) writeProgress({ skipped: [item] });
    advance("skipped");
  };

  const back = () => {
    const prev = STEP_IDS[stepIndex(current) - 1];
    if (prev !== undefined) goTo(prev);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void primary();
  };

  const signOut = async () => {
    setSigningOut(true);
    try {
      if ((await onSignOut?.()) === false) setSigningOut(false);
    } catch {
      onNotify("Could not sign out. Check your connection and try again.");
      setSigningOut(false);
    }
  };

  // Before the workspace exists the rail only reaches the steps that create it.
  const canVisit = (id: StepId) => created !== null || !needsWorkspace(id);

  const index = stepIndex(current);
  const wsName = created?.name || draft.name;
  const label = busy
    ? "Creating..."
    : linksBusy
      ? "Creating links..."
      : primaryLabel(current, {
          hasInvites,
          pendingInvites,
          workspaceCreated: created !== null,
          workspaceName: wsName || "workspace",
        });
  const skipped = countSkipped(records);
  const title =
    current === "done"
      ? skipped > 0 || wasResumed
        ? "Your workspace is ready"
        : `${wsName} is ready`
      : STEP_COPY[current].title;
  const lead =
    current === "done"
      ? skipped > 0
        ? `${skipped} skipped ${skipped === 1 ? "step waits" : "steps wait"} in Getting started on Home, one click from where you need ${skipped === 1 ? "it" : "them"}.`
        : wasResumed
          ? "Anything you skipped waits in Getting started on Home. Your workspace syncs to this device and keeps working offline."
          : "Every step is done. Your workspace syncs to this device and keeps working offline."
      : STEP_COPY[current].lead;

  return (
    <div {...stylex.props(styles.page, app === "desktop" && styles.pageFill)}>
      <header {...stylex.props(styles.header)}>
        <span {...stylex.props(styles.brand)}>
          <RumikMark size={22} />
          <span {...stylex.props(styles.brandName)}>Rumik</span>
        </span>
        <span aria-hidden="true" {...stylex.props(styles.divider)} />
        <span {...stylex.props(styles.context)}>
          {hasWorkspaces ? "Set up another workspace" : "Set up your workspace"}
        </span>
        <span {...stylex.props(styles.grow)} />
        <span {...stylex.props(styles.account)}>
          {hasWorkspaces && onBackToWorkspaces !== undefined && (
            <button type="button" onClick={onBackToWorkspaces} {...stylex.props(styles.back)}>
              Back to your workspaces
            </button>
          )}
          {email !== undefined && (
            <span {...stylex.props(styles.signedIn)}>
              Signed in as <span {...stylex.props(styles.email)}>{email}</span>
            </span>
          )}
          {onSignOut !== undefined && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={signingOut || busy}
              onClick={() => void signOut()}
            >
              Sign out
            </Button>
          )}
        </span>
      </header>
      <div
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={1}
        aria-valuemax={11}
        aria-valuenow={index + 1}
        {...stylex.props(styles.bar)}
      >
        <div {...stylex.props(styles.fill)} style={{ width: `${(index / 10) * 100}%` }} />
      </div>
      <main {...stylex.props(styles.body)}>
        <FlowRail
          current={current}
          records={records}
          workspaceName={wsName}
          canVisit={canVisit}
          onVisit={goTo}
        />
        <FlowMobileHeader current={current} records={records} />
        <section {...stylex.props(styles.formCol)} aria-labelledby="flow-step-title">
          <form noValidate onSubmit={onSubmit} {...stylex.props(styles.form)}>
            <div
              ref={fieldsRef}
              data-flow-fields=""
              {...(READ_ONLY_STEPS.has(current)
                ? { role: "group", tabIndex: 0, "aria-labelledby": "flow-step-title" }
                : {})}
              {...stylex.props(styles.fields)}
            >
              <div key={current} {...stylex.props(styles.head, ui.enter)}>
                <span {...stylex.props(styles.capRow)}>
                  <span {...stylex.props(ui.cap)}>
                    Step {index + 1} of {STEP_IDS.length}
                  </span>
                  {canSkip(current) && (
                    <span {...stylex.props(ui.chip, styles.optional)}>Optional</span>
                  )}
                </span>
                <h1 id="flow-step-title" {...stylex.props(styles.title)}>
                  {title}
                </h1>
                <p {...stylex.props(styles.lead)}>{lead}</p>
              </div>
              <StepForm
                step={current}
                draft={draft}
                set={set}
                created={created}
                githubSetup={githubSetup}
                issue={issue}
                deviceZone={deviceZone}
                host={host}
                webUrl={webUrl}
                app={app}
                siteUrl={siteUrl}
                records={records}
                resumed={wasResumed}
                onName={onName}
                onSlug={onSlug}
                onPrefix={onPrefix}
                onTeam={onTeam}
                onAddTeam={onAddTeam}
                onRemoveTeam={onRemoveTeam}
                onInvite={onInvite}
                onAddInvite={onAddInvite}
                onRemoveInvite={onRemoveInvite}
                onCreateLinks={() => void createLinks()}
                linksBusy={linksBusy}
                onShortcut={onShortcut}
                onDraftAction={() => onDraftAction()}
              />
            </div>
            <div {...stylex.props(styles.footer)}>
              {index > 0 && (
                <Button type="button" variant="ghost" disabled={busy} onClick={back}>
                  <Icon d={ICONS.arrowLeft} size={13} />
                  Back
                </Button>
              )}
              <span {...stylex.props(styles.advance)}>
                {canSkip(current) && (
                  <Button type="button" variant="ghost" disabled={busy || linksBusy} onClick={skip}>
                    Skip for now
                  </Button>
                )}
                <Button type="submit" disabled={!valid || busy || linksBusy}>
                  {label}
                  <Icon d={ICONS.arrowRight} size={13} />
                </Button>
              </span>
              <span {...stylex.props(styles.hint)} aria-hidden="true">
                <Keys keys={["Enter"]} /> to continue
              </span>
            </div>
          </form>
        </section>
        <StepPreview
          step={current}
          draft={draft}
          created={created}
          records={records}
          host={host}
          app={app}
          onDraftAction={onDraftAction}
          replayKey={replayKey}
          onReplay={() => setReplayKey((key) => key + 1)}
        />
      </main>
    </div>
  );
}
