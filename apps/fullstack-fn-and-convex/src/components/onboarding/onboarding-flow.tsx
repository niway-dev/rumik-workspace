import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import { Button, RumikMark } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import type { ChecklistItemId, GettingStartedPatch } from "@rumik/domain/onboarding";
import { newLogicalId } from "@rumik/domain/scope";
import { motion } from "@rumik/tokens/motion.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

import { env } from "@/env/client";
import { errorData, errorMessage } from "@/lib/convex-errors";
import { slugFromName } from "@/lib/slug";

import { isIssuePrefix, isSlug, isUppercaseKey, keyFromName, prefixFromName } from "./derive";
import { FlowMobileHeader, FlowRail } from "./flow-rail";
import {
  CREATE_STEP,
  SHORTCUTS,
  SKIP_ITEM,
  STEP_COPY,
  STEP_IDS,
  STEPS_BEFORE_CREATE,
  canSkip,
  countSkipped,
  needsWorkspace,
  primaryLabel,
  resumedRecords,
  stepIndex,
  type ShortcutId,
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
import { StepForm } from "./step-forms";
import { StepPreview } from "./step-previews";

const styles = stylex.create({
  page: {
    backgroundColor: v5.bg,
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    fontFamily: v5.fontUi,
    fontSize: "13px",
    lineHeight: 1.5,
    minHeight: "100svh",
  },
  header: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px 12px",
    minHeight: "56px",
    paddingBlock: "8px",
    paddingInline: "clamp(16px, 2.5vw, 28px)",
  },
  brand: { alignItems: "center", display: "flex", gap: "9px", whiteSpace: "nowrap" },
  brandName: { fontSize: "14px", fontWeight: 600, letterSpacing: "-0.01em" },
  divider: {
    backgroundColor: v5.line2,
    display: { default: "block", "@media (max-width: 760px)": "none" },
    height: "16px",
    width: "1px",
  },
  context: {
    color: v5.ink2,
    display: { default: "inline", "@media (max-width: 760px)": "none" },
    fontSize: "13px",
  },
  grow: { flexGrow: 1 },
  account: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "4px 10px" },
  signedIn: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
    maxWidth: "min(320px, 60vw)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  email: { color: v5.ink2 },
  back: {
    color: v5.ink2,
    fontSize: "12.5px",
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
  bar: { backgroundColor: v5.line, height: "2px" },
  fill: {
    backgroundColor: v5Accent.acc,
    height: "100%",
    transitionDuration: { default: "0.4s", [motion.reducedMotion]: "0s" },
    transitionProperty: "width",
    transitionTimingFunction: "cubic-bezier(.2,.7,.2,1)",
  },
  body: { display: "flex", flexGrow: 1, flexWrap: "wrap", minHeight: 0 },
  formCol: {
    borderRightColor: v5.line,
    borderRightStyle: "solid",
    borderRightWidth: { default: "1px", "@media (max-width: 760px)": "0" },
    boxSizing: "border-box",
    display: "flex",
    flexBasis: "430px",
    flexDirection: "column",
    flexGrow: { default: 0, "@media (max-width: 760px)": 1 },
    flexShrink: 1,
    minWidth: 0,
    paddingBlock: { default: "40px 28px", "@media (max-width: 760px)": "24px 20px" },
    paddingInline: { default: "40px", "@media (max-width: 760px)": "16px" },
  },
  form: { display: "flex", flexDirection: "column", flexGrow: 1, gap: "24px" },
  head: { display: "flex", flexDirection: "column", gap: "10px" },
  capRow: { alignItems: "center", display: "flex", gap: "8px" },
  optional: { fontSize: "10.5px", height: "18px" },
  title: {
    color: v5.ink,
    fontSize: "26px",
    fontWeight: 600,
    letterSpacing: "-0.025em",
    lineHeight: 1.15,
    margin: 0,
    textWrap: "balance",
  },
  lead: { color: v5.ink2, fontSize: "13.5px", lineHeight: 1.6, margin: 0 },
  footer: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "10px 8px",
    marginTop: "auto",
    paddingTop: "18px",
  },
  hint: {
    color: v5.ink3,
    display: { default: "flex", "@media (max-width: 760px)": "none" },
    flexBasis: "100%",
    fontSize: "11.5px",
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

export type OnboardingFlowProps = {
  /** The signed-in person's name, the default for "Your name". */
  sessionName?: string;
  /** The signed-in account, shown in the header so a wrong account is easy to spot. */
  email?: string;
  /** Ends the session; it rejects when that fails. */
  onSignOut?: () => Promise<void>;
  /** The person already has a workspace: this is an extra one, and a way back is offered. */
  hasWorkspaces?: boolean;
  /** `?workspace=`: the slug of the workspace this flow already created, when it resumes. */
  workspaceSlug?: string;
  /** `?step=`: the step to resume on. Only steps after the workspace exists are honored. */
  step?: StepId;
};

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
    source: "empty",
    draftStage: "live",
    scopes: ["read", "drafts:write", "lease"],
    snippet: "mcp",
    learned: [],
    lastShortcut: null,
  };
}

function browserHost() {
  return typeof window === "undefined" ? "rumik.app" : window.location.host;
}

/**
 * The first-run flow: eleven steps, a rail, a form column and a live preview. Steps 1 to 3
 * create the workspace; the rest run against it at `/onboarding?workspace=<slug>&step=<id>`, so
 * a reload resumes where the member was. Each skip lands in Getting started on Home.
 */
export function OnboardingFlow({
  sessionName = "",
  email,
  onSignOut,
  hasWorkspaces = false,
  workspaceSlug,
  step: resumeStep,
}: OnboardingFlowProps) {
  const navigate = useNavigate();
  const createWorkspace = useMutation(api.workspaces.createWorkspace);
  const createTeam = useMutation(api.teams.createTeam);
  const createInvitation = useMutation(api.invitations.createInvitation);
  const updatePrefs = useMutation(api.memberPrefs.updateMemberPrefs);

  const [deviceZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [host] = useState(browserHost);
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
  // A reload loses the skips made before it: the done step then stops claiming every step is done.
  const [wasResumed, setWasResumed] = useState(false);

  const set = (patch: Partial<FlowDraft>) => setDraft((prev) => ({ ...prev, ...patch }));

  // The session loads after the first paint. Fill the name once it arrives, never over a typed one.
  useEffect(() => {
    setDraft((prev) => (prev.displayName ? prev : { ...prev, displayName: sessionName }));
  }, [sessionName]);

  // Resume: the URL names a workspace this member belongs to; load it and its teams.
  const mine = useQuery(api.workspaces.listMyWorkspaces, workspaceSlug ? {} : "skip");
  const resumeId = mine?.find((row) => row.slug === workspaceSlug)?.workspaceId;
  const workspaceId = created?.workspaceId ?? resumeId;
  const resumed = useQuery(
    api.workspaces.getWorkspace,
    created === null && resumeId !== undefined ? { workspaceId: resumeId } : "skip",
  );
  const teams = useQuery(api.teams.listTeams, workspaceId ? { workspaceId } : "skip");

  // It waits for both answers, which can land in either order: the teams seed the flow once.
  useEffect(() => {
    if (created !== null || resumed == null || teams === undefined) return;
    const step = resumeStep && needsWorkspace(resumeStep) ? resumeStep : "invite";
    const rows = teams.map((t) => ({ teamId: t.teamId, name: t.name, key: t.key }));
    setCreated({
      workspaceId: resumed.workspaceId,
      slug: resumed.slug,
      name: resumed.name,
      teams: rows,
    });
    setDraft((prev) => ({
      ...prev,
      displayName: resumed.me.displayName || prev.displayName,
      name: resumed.name,
      slug: resumed.slug,
      issuePrefix: resumed.issuePrefix,
      timezone: resumed.timezone,
      teams: rows.map((t) => ({ id: rowId(), name: t.name, key: t.key, keyEdited: true })),
    }));
    setWasResumed(true);
    setRecords(resumedRecords(step, []));
    setCurrent(step);
  }, [created, resumed, resumeStep, teams]);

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

  const onShortcut = (id: ShortcutId) => {
    setDraft((prev) => ({
      ...prev,
      learned: prev.learned.includes(id) ? prev.learned : [...prev.learned, id],
      lastShortcut: id,
    }));
  };

  // Learning every shortcut finishes the keys item once; the write stays out of the state updater.
  const learnedAll = draft.learned.length === SHORTCUTS.length;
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
      toast.error("Your teams are still loading. Try again in a moment.");
      return false;
    }
    const repeated = duplicateInviteIds(draft.invites);
    if (repeated.size > 0) {
      toast.error("An email is listed twice. Remove one row: a second link replaces the first.");
      return false;
    }
    const pending = draft.invites.filter((row) => hasEmail(row) && row.link === undefined);
    if (pending.length === 0) return true;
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
        onInvite(row.id, { link: `${window.location.origin}/invite/${result.token}` });
      } catch (error) {
        ok = false;
        toast.error(`${row.email}: ${errorMessage(error)}`);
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
      void navigate({
        to: "/onboarding",
        search: { workspace: created.slug, step },
        replace: true,
      });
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
        toast.error("Getting started could not be saved. Your workspace is ready all the same.");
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
          toast.error(
            `Team ${row.key}: ${errorMessage(error)} Add it later from the Workspace page.`,
          );
        }
      }
      const done: ChecklistItemId[] = ["workspace", "teams"];
      void seedProgress(result.workspaceId, {
        ...(draft.role ? { role: draft.role } : {}),
        done,
      });
      setCreated({
        workspaceId: result.workspaceId,
        slug: result.slug,
        name: draft.name.trim(),
        teams: [],
      });
      setRecords((prev) => ({ ...prev, teams: "done" }));
      setCurrent("invite");
      void navigate({
        to: "/onboarding",
        search: { workspace: result.slug, step: "invite" },
        replace: true,
      });
    } catch (error) {
      const field = errorData(error)?.field;
      const owner = field === undefined ? undefined : FIELD_STEP[field];
      if (field !== undefined && owner !== undefined) {
        // Jump back to the step that owns the field and say it there, not in a toast.
        setIssue({ field, message: errorMessage(error) });
        setCurrent(owner);
      } else {
        toast.error(errorMessage(error));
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
        toast.error(`Finish "${STEP_COPY[unfinished].label}" first.`);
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
      if (created !== null) void navigate({ to: "/w/$slug", params: { slug: created.slug } });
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
      await onSignOut?.();
    } catch {
      toast.error("Could not sign out. Check your connection and try again.");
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
    <div {...stylex.props(styles.page)}>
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
          {hasWorkspaces && (
            <Link to="/" {...stylex.props(styles.back)}>
              Back to your workspaces
            </Link>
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
              issue={issue}
              deviceZone={deviceZone}
              host={host}
              siteUrl={env.VITE_CONVEX_SITE_URL}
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
            <div {...stylex.props(styles.footer)}>
              {index > 0 && (
                <Button type="button" variant="ghost" disabled={busy} onClick={back}>
                  <Icon d={ICONS.arrowLeft} size={13} />
                  Back
                </Button>
              )}
              <span {...stylex.props(styles.grow)} />
              {canSkip(current) && (
                <Button type="button" variant="ghost" disabled={busy || linksBusy} onClick={skip}>
                  Skip for now
                </Button>
              )}
              <Button type="submit" disabled={!valid || busy || linksBusy}>
                {label}
                <Icon d={ICONS.arrowRight} size={13} />
              </Button>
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
          onDraftAction={onDraftAction}
          replayKey={replayKey}
          onReplay={() => setReplayKey((key) => key + 1)}
        />
      </main>
    </div>
  );
}
