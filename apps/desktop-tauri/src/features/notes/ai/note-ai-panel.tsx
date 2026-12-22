import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "@rumik/i18n";
import {
  buildHandoffText,
  diffLines,
  isArtifactKey,
  noteBlocks,
  type FeatureTicket,
  type FormalDoc,
} from "@rumik/domain/docs";
import { AgentHandoffDialog, Button, NativeSelect, NoteDiff } from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";
import { commands, type ProviderView } from "@/bindings";
import { useAdeConfigured } from "@/features/docs/use-ade-resolver";
import {
  createByokRun,
  createTauriAiProvidersApi,
  createTauriAiStreamApi,
  type AiProvidersApi,
  type AiStreamApi,
} from "./ai-adapter";
import { NOTE_AI_CODEC, cancelNoteAi, runNoteAi } from "./note-ai-runner";
import {
  AI_PROVIDERS_CHANGED,
  CLI_RUNNER,
  readStoredRunner,
  runnableProviders,
  storeRunner,
} from "./note-ai-runner-choice";
import {
  applyResult,
  blockRows,
  previewOf,
  runNoteAiRequest,
  type NoteAiEditor,
  type NoteAiResult,
  type NoteAiRun,
  type NoteAiState,
} from "./note-ai-session";
import { newSpawnIds, type SpawnIds, type SpawnedDoc } from "./spawn-doc";
import { setTicketPrefill } from "./ticket-prefill";

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column", gap: "10px" },
  panel: {
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "12px",
  },
  closed: { display: "none" },
  row: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  muted: { color: v5.ink3, fontSize: "12.5px", margin: 0 },
  heading: { color: v5.ink2, fontSize: "12.5px", fontWeight: 600, margin: 0 },
  error: { color: v5.danger, fontSize: "12.5px", margin: 0 },
  blocks: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    margin: 0,
    maxHeight: "160px",
    overflowY: "auto",
    padding: 0,
  },
  block: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    fontSize: "13px",
    gap: "8px",
    listStyle: "none",
  },
  live: {
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    fontSize: "12.5px",
    margin: 0,
    maxHeight: "160px",
    overflowY: "auto",
    padding: "6px 8px",
    whiteSpace: "pre-wrap",
  },
  askInput: {
    backgroundColor: "transparent",
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    flexGrow: 1,
    fontSize: "13px",
    minWidth: "200px",
    padding: "6px 8px",
  },
});

export type NoteAiTeam = { id: string; name: string };

export type NoteAiPanelProps = {
  noteId: string;
  profileKey: string | null;
  online: boolean;
  readOnly: boolean;
  teams: readonly NoteAiTeam[];
  /** The live editor of the note, or `null` while it is not mounted. */
  getEditor(): NoteAiEditor | null;
  /** Creates the workspace document; the ids stay the same across retries of one proposal. */
  createDoc(input: { title: string; content: unknown; ids: SpawnIds }): Promise<SpawnedDoc>;
  /** Opens a team's issue screen, where the prefilled New issue dialog waits. */
  onOpenTeam(teamId: string): void;
  /** With `onOpenChange`, the host owns whether the panel shows and draws its own trigger. */
  open?: boolean;
  onOpenChange?(open: boolean): void;
  /** Summarizes one recording of the note; a new `nonce` asks again. */
  request?: { recordingId: string; nonce: number } | undefined;
  /** Test seams; the app uses the sandboxed CLI run and its cancel command. */
  run?: NoteAiRun;
  cancelRun?: () => Promise<void>;
  configured?: boolean;
  /** Test seams for the bring-your-own-key providers; the app reads them from the Rust core. */
  providersApi?: AiProvidersApi;
  streamApi?: AiStreamApi;
};

const priorityCode = (value: number | undefined): 0 | 1 | 2 | 3 | 4 =>
  value === 1 || value === 2 || value === 3 || value === 4 ? value : 0;

const reasonOf = (error: unknown): string =>
  typeof error === "string" ? error : error instanceof Error ? error.message : "Unknown error";

/**
 * The note's AI tools: pick blocks, ask for a summary, a formal doc, a ticket or an answer, read
 * the proposal beside the old text, and apply it only by pressing a button. The model never
 * writes: its answer is validated, shown, and applied (or discarded) by the member. A document or
 * a ticket leaves the note untouched; the handoff to an agent only prepares text to copy.
 */
export function NoteAiPanel({
  noteId,
  profileKey,
  online,
  readOnly,
  teams,
  getEditor,
  createDoc,
  onOpenTeam,
  run = runNoteAi,
  cancelRun = cancelNoteAi,
  configured,
  providersApi,
  streamApi,
  open: openProp,
  onOpenChange,
  request,
}: NoteAiPanelProps) {
  const t = useTranslations("noteAi");
  const adeConfigured = useAdeConfigured();
  const [openState, setOpenState] = useState(false);
  const controlled = onOpenChange !== undefined;
  const open = controlled ? (openProp ?? false) : openState;
  const setOpen = (next: boolean) => (controlled ? onOpenChange(next) : setOpenState(next));
  const [providers, setProviders] = useState<ProviderView[]>([]);
  // Whether the list was read since the panel opened: until then the chosen runner is unknown.
  const [providersRead, setProvidersRead] = useState(false);
  const [runner, setRunner] = useState<string>(readStoredRunner);
  // The streamed text so far, shown read-only while the request runs. It is never applied: only
  // the validated proposal is.
  const [live, setLive] = useState("");
  const providersOf = useRef(providersApi);
  providersOf.current = providersApi;
  const streamsOf = useRef(streamApi);
  streamsOf.current = streamApi;
  const usable = useMemo(() => runnableProviders(providers), [providers]);
  const provider = usable.find((candidate) => candidate.id === runner) ?? null;
  // A removed provider, or a key that was cleared, falls back to the CLI instead of a dead choice.
  const usesProvider = provider !== null;
  const isConfigured = usesProvider || (configured ?? adeConfigured);
  const [rows, setRows] = useState<ReturnType<typeof blockRows>>([]);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [question, setQuestion] = useState("");
  const [state, setState] = useState<NoteAiState>({ phase: "idle" });
  const [notice, setNotice] = useState<string | null>(null);
  const [teamId, setTeamId] = useState("");
  const generation = useRef(0);
  const abort = useRef<AbortController | null>(null);
  // The caller's `getEditor` is a fresh function on every render; the latest one is read through a
  // ref so a parent re-render (a save, a title edit) never reloads the rows or clears the selection.
  const editorOf = useRef(getEditor);
  editorOf.current = getEditor;
  // Dropping a run must also stop the CLI process in the Rust core, not only ignore its answer.
  const cancelOf = useRef(cancelRun);
  cancelOf.current = cancelRun;
  const inFlight = useRef(false);
  const killRun = useCallback(() => {
    if (!inFlight.current) return;
    inFlight.current = false;
    void cancelOf.current().catch(() => {});
  }, []);

  const refresh = useCallback(() => {
    const content = editorOf.current()?.getContent();
    setRows(content === undefined ? [] : blockRows(content));
    setSelected(new Set());
  }, []);

  useEffect(() => {
    if (open) refresh();
  }, [open, refresh, noteId]);

  const loadProviders = useCallback(async () => {
    try {
      const api = providersOf.current ?? createTauriAiProvidersApi();
      setProviders(await api.list());
    } catch {
      setProviders([]);
    }
    setProvidersRead(true);
  }, []);

  // Providers are read when the panel opens and again when Settings changes one.
  useEffect(() => {
    if (!open) return;
    void loadProviders();
    window.addEventListener(AI_PROVIDERS_CHANGED, loadProviders);
    return () => {
      window.removeEventListener(AI_PROVIDERS_CHANGED, loadProviders);
      setProvidersRead(false);
    };
  }, [open, loadProviders]);

  const chooseRunner = (next: string) => {
    setRunner(next);
    storeRunner(next);
  };

  const activeRun: NoteAiRun = useMemo(
    () =>
      provider === null
        ? run
        : createByokRun(streamsOf.current ?? createTauriAiStreamApi(), provider.id),
    [provider, run],
  );

  // Leaving the note drops a run in flight, its answer and the CLI process; hiding the panel
  // keeps the run going.
  useEffect(
    () => () => {
      generation.current += 1;
      abort.current?.abort();
      killRun();
    },
    [noteId, killRun],
  );

  useEffect(() => {
    if (teamId === "" && teams[0] !== undefined) setTeamId(teams[0].id);
  }, [teams, teamId]);

  const start = useCallback(
    async (task: "summary" | "doc" | "ticket" | "askAi", covered = selected) => {
      const editor = editorOf.current();
      if (editor === null) return;
      generation.current += 1;
      const mine = generation.current;
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      setNotice(null);
      setLive("");
      setState({ phase: "running", task });
      // Only the CLI is a process to kill; a provider request is cancelled through its signal.
      inFlight.current = provider === null;
      try {
        const result = await runNoteAiRequest({
          task,
          ...(task === "askAi" ? { question } : {}),
          content: editor.getContent(),
          selected: covered,
          run: activeRun,
          codec: NOTE_AI_CODEC,
          signal: controller.signal,
          onDelta: (text) => {
            if (generation.current === mine) setLive(text);
          },
        });
        if (generation.current !== mine) return;
        inFlight.current = false;
        setState({ phase: "result", result });
      } catch (error) {
        if (generation.current !== mine) return;
        inFlight.current = false;
        setState({ phase: "error", message: reasonOf(error) });
      }
    },
    [question, activeRun, provider, selected],
  );

  // Declared after the rows effect above, so opening the panel does not clear this selection.
  const asked = useRef(0);
  useEffect(() => {
    // Waiting for the providers: running early would send the text to the CLI instead of the
    // provider the member chose.
    if (request === undefined || request.nonce === asked.current || !providersRead) return;
    asked.current = request.nonce;
    const content = editorOf.current()?.getContent();
    if (content === undefined) return;
    const index = noteBlocks(content).findIndex(
      (block) =>
        block.type === "recordingBlock" &&
        (block.attrs as { recordingId?: unknown } | undefined)?.recordingId === request.recordingId,
    );
    if (index < 0) return;
    refresh();
    const covered = new Set([index]);
    setSelected(covered);
    if (!readOnly && isConfigured) void start("summary", covered);
  }, [request, providersRead, readOnly, isConfigured, refresh, start]);

  const cancel = () => {
    generation.current += 1;
    abort.current?.abort();
    killRun();
    setState({ phase: "idle" });
    setNotice(t("cancelled"));
  };

  const apply = (result: NoteAiResult) => {
    const editor = editorOf.current();
    const outcome =
      editor === null
        ? { ok: false as const, reason: "refused" as const }
        : applyResult(result, editor);
    setState({ phase: "idle" });
    setNotice(outcome.ok ? t("applied") : t(outcome.reason));
    if (outcome.ok) refresh();
  };

  const toggle = (index: number) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  const running = state.phase === "running";
  const busy = running || readOnly || !isConfigured;

  // Collapsing only hides the panel: the proposal, a create in flight and its idempotent ids stay
  // mounted, so reopening never offers a second create for a document that may already exist.
  return (
    <>
      {open || controlled ? null : (
        <div {...stylex.props(styles.row)}>
          <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
            {t("toggleOpen")}
          </Button>
        </div>
      )}
      <section
        aria-label={t("title")}
        hidden={!open}
        {...stylex.props(styles.panel, !open && styles.closed)}
      >
        <div {...stylex.props(styles.row)}>
          <h3 {...stylex.props(styles.heading)}>{t("title")}</h3>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
            {t("toggleClose")}
          </Button>
        </div>
        {usable.length > 0 ? (
          <label {...stylex.props(styles.row)}>
            <span {...stylex.props(styles.muted)}>{t("runWith")}</span>
            <NativeSelect
              value={usesProvider ? runner : CLI_RUNNER}
              disabled={running}
              onChange={(event) => chooseRunner(event.target.value)}
            >
              <option value={CLI_RUNNER}>{t("runWithCli")}</option>
              {usable.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.label}
                </option>
              ))}
            </NativeSelect>
          </label>
        ) : null}
        {provider !== null ? (
          <p role="note" {...stylex.props(styles.muted)}>
            {provider.local
              ? t("privacyLocal", { host: provider.host })
              : t("privacyRemote", { host: provider.host })}
          </p>
        ) : isConfigured ? (
          <p {...stylex.props(styles.muted)}>{t("privacy")}</p>
        ) : (
          <p role="status" {...stylex.props(styles.muted)}>
            {t("notConfigured")}
          </p>
        )}
        <div {...stylex.props(styles.root)}>
          <p {...stylex.props(styles.heading)}>{t("selectionHeading")}</p>
          {rows.length === 0 ? (
            <p {...stylex.props(styles.muted)}>{t("selectionEmpty")}</p>
          ) : (
            <>
              <p {...stylex.props(styles.muted)}>{t("selectionHint")}</p>
              <ul {...stylex.props(styles.blocks)}>
                {rows.map((row) => (
                  <li key={row.index} {...stylex.props(styles.block)}>
                    <label {...stylex.props(styles.block)}>
                      <input
                        type="checkbox"
                        checked={selected.has(row.index)}
                        onChange={() => toggle(row.index)}
                        aria-label={t("blockLabel", { text: row.preview })}
                      />
                      <span>{row.preview}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div {...stylex.props(styles.row)}>
            <Button size="sm" variant="ghost" onClick={refresh}>
              {t("refresh")}
            </Button>
          </div>
        </div>
        <div {...stylex.props(styles.row)}>
          <Button size="sm" disabled={busy} onClick={() => void start("summary")}>
            {t("summarize")}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void start("doc")}>
            {t("makeDoc")}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void start("ticket")}>
            {t("makeTicket")}
          </Button>
        </div>
        <form
          {...stylex.props(styles.row)}
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && question.trim() !== "") void start("askAi");
          }}
        >
          <input
            aria-label={t("askLabel")}
            placeholder={t("askPlaceholder")}
            value={question}
            maxLength={2000}
            onChange={(event) => setQuestion(event.target.value)}
            {...stylex.props(styles.askInput)}
          />
          <Button size="sm" type="submit" disabled={busy || question.trim() === ""}>
            {t("ask")}
          </Button>
        </form>
        {running ? (
          <div role="status" {...stylex.props(styles.row)}>
            <span {...stylex.props(styles.muted)}>{t("running")}</span>
            <Button size="sm" variant="ghost" onClick={cancel}>
              {t("cancel")}
            </Button>
          </div>
        ) : null}
        {running && live !== "" ? (
          <div {...stylex.props(styles.root)}>
            <p {...stylex.props(styles.muted)}>{t("liveHeading")}</p>
            <pre aria-label={t("liveLabel")} {...stylex.props(styles.live)}>
              {live}
            </pre>
          </div>
        ) : null}
        {state.phase === "error" ? (
          <div role="alert" {...stylex.props(styles.row)}>
            <p {...stylex.props(styles.error)}>{t("failed", { reason: state.message })}</p>
            <Button size="sm" variant="ghost" onClick={() => setState({ phase: "idle" })}>
              {t("discard")}
            </Button>
          </div>
        ) : null}
        {notice === null ? null : (
          <p role="status" {...stylex.props(styles.muted)}>
            {notice}
          </p>
        )}
        {state.phase === "result" ? (
          <ResultView
            key={generation.current}
            result={state.result}
            online={online}
            profileKey={profileKey}
            noteId={noteId}
            teams={teams}
            teamId={teamId}
            onTeamChange={setTeamId}
            createDoc={createDoc}
            onApply={() => apply(state.result)}
            onDiscard={() => setState({ phase: "idle" })}
            onOpenTeam={onOpenTeam}
          />
        ) : null}
      </section>
    </>
  );
}

function ResultView({
  result,
  online,
  profileKey,
  noteId,
  teams,
  teamId,
  onTeamChange,
  createDoc,
  onApply,
  onDiscard,
  onOpenTeam,
}: {
  result: NoteAiResult;
  online: boolean;
  profileKey: string | null;
  noteId: string;
  teams: readonly NoteAiTeam[];
  teamId: string;
  onTeamChange(id: string): void;
  createDoc: NoteAiPanelProps["createDoc"];
  onApply(): void;
  onDiscard(): void;
  onOpenTeam(teamId: string): void;
}) {
  const t = useTranslations("noteAi");
  const { task, proposal } = result;

  if (task === "summary" || task === "askAi") {
    const { lines, mode } = previewOf(result);
    return (
      <div {...stylex.props(styles.root)}>
        <NoteDiff
          lines={lines}
          label={t("compareLabel")}
          kindLabels={{ add: t("kindAdd"), remove: t("kindRemove"), same: t("kindSame") }}
        />
        <div {...stylex.props(styles.row)}>
          <Button size="sm" onClick={onApply}>
            {mode === "replace" ? t("applyReplace") : t("applyAfter")}
          </Button>
          <Button size="sm" variant="ghost" onClick={onDiscard}>
            {t("discard")}
          </Button>
        </div>
      </div>
    );
  }

  if (task === "doc") {
    return (
      <DocResult
        doc={proposal.value as FormalDoc}
        blocks={proposal.blocks}
        online={online}
        profileKey={profileKey}
        noteId={noteId}
        createDoc={createDoc}
        onDiscard={onDiscard}
        compare={<Compare result={result} />}
      />
    );
  }

  const ticket = proposal.value as FeatureTicket;
  return (
    <div {...stylex.props(styles.root)}>
      <p {...stylex.props(styles.heading)}>{t("ticketHeading")}</p>
      <p {...stylex.props(styles.heading)}>{ticket.title}</p>
      <Compare result={result} />
      {teams.length === 0 ? (
        <p {...stylex.props(styles.muted)}>{t("noTeams")}</p>
      ) : (
        <label {...stylex.props(styles.row)}>
          <span {...stylex.props(styles.muted)}>{t("ticketTeam")}</span>
          <NativeSelect value={teamId} onChange={(event) => onTeamChange(event.target.value)}>
            {teams.map((team) => (
              <option key={team.id} value={team.id}>
                {team.name}
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
      <p {...stylex.props(styles.muted)}>{t("ticketNext")}</p>
      <div {...stylex.props(styles.row)}>
        <Button
          size="sm"
          disabled={teamId === ""}
          onClick={() => {
            setTicketPrefill({
              teamId,
              title: ticket.title,
              description: { type: "doc", content: proposal.blocks },
              priority: priorityCode(ticket.priority),
              noteId,
            });
            onOpenTeam(teamId);
          }}
        >
          {t("openTicket")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDiscard}>
          {t("discard")}
        </Button>
      </div>
      <HandoffButton kind="ticket" profileKey={profileKey} noteId={noteId} knownKey={null} />
    </div>
  );
}

/** The covered text of the note beside the proposal, so nothing moves into a shared artifact unread. */
function Compare({ result }: { result: NoteAiResult }) {
  const t = useTranslations("noteAi");
  return (
    <NoteDiff
      lines={diffLines(result.before, result.proposal.markdown)}
      label={t("compareLabel")}
      kindLabels={{ add: t("kindAdd"), remove: t("kindRemove"), same: t("kindSame") }}
    />
  );
}

function DocResult({
  doc,
  blocks,
  online,
  profileKey,
  noteId,
  createDoc,
  onDiscard,
  compare,
}: {
  doc: FormalDoc;
  blocks: unknown[];
  online: boolean;
  profileKey: string | null;
  noteId: string;
  createDoc: NoteAiPanelProps["createDoc"];
  onDiscard(): void;
  compare: ReactNode;
}) {
  const t = useTranslations("noteAi");
  const [title, setTitle] = useState(doc.title);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<SpawnedDoc | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // One set of ids per proposal: a retry after a lost response replays the same create.
  const ids = useRef<SpawnIds>(newSpawnIds());

  const create = async () => {
    if (creating || created !== null) return;
    setCreating(true);
    setFailure(null);
    try {
      const made = await createDoc({
        title: title.trim() === "" ? doc.title : title.trim(),
        content: { type: "doc", content: blocks },
        ids: ids.current,
      });
      setCreated(made);
    } catch (error) {
      setFailure(reasonOf(error));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div {...stylex.props(styles.root)}>
      <p {...stylex.props(styles.heading)}>{t("docHeading")}</p>
      <label {...stylex.props(styles.row)}>
        <span {...stylex.props(styles.muted)}>{t("titleField")}</span>
        <input
          value={title}
          maxLength={200}
          disabled={created !== null}
          onChange={(event) => setTitle(event.target.value)}
          {...stylex.props(styles.askInput)}
        />
      </label>
      {compare}
      <p {...stylex.props(styles.muted)}>{t("docScope")}</p>
      {online ? null : (
        <p role="status" {...stylex.props(styles.muted)}>
          {t("needsOnline")}
        </p>
      )}
      {failure === null ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {t("createFailed", { reason: failure })}
        </p>
      )}
      {created === null ? null : (
        <p role="status" {...stylex.props(styles.muted)}>
          {t("created", { key: created.key })}
        </p>
      )}
      <div {...stylex.props(styles.row)}>
        <Button
          size="sm"
          disabled={!online || creating || created !== null}
          onClick={() => void create()}
        >
          {creating ? t("creating") : t("createDoc")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDiscard}>
          {t("discard")}
        </Button>
      </div>
      {created === null ? null : (
        <HandoffButton kind="doc" profileKey={profileKey} noteId={noteId} knownKey={created.key} />
      )}
    </div>
  );
}

/** Opens the copy-only handoff preview. A ticket's key is typed by the member: it exists only once they press Create. */
function HandoffButton({
  kind,
  knownKey,
  profileKey,
  noteId,
}: {
  kind: "ticket" | "doc";
  knownKey: string | null;
  profileKey: string | null;
  noteId: string;
}) {
  const t = useTranslations("noteAi");
  const [open, setOpen] = useState(false);
  const [typedKey, setTypedKey] = useState("");
  const [audioPaths, setAudioPaths] = useState<string[]>([]);
  const [useAudio, setUseAudio] = useState(false);
  const [edited, setEdited] = useState<string | null>(null);

  const key = knownKey ?? typedKey;
  const valid = isArtifactKey(key);
  const audioPath = audioPaths.length > 0 && useAudio ? audioPaths.join(", ") : null;
  const generated = useMemo(
    () => (valid ? buildHandoffText({ key, kind, audioPath }) : ""),
    [valid, key, kind, audioPath],
  );
  useEffect(() => setEdited(null), [generated]);

  useEffect(() => {
    if (!open || profileKey === null) return;
    let live = true;
    void (async () => {
      try {
        const parts = await commands.noteAudioList(profileKey, noteId);
        const paths = await Promise.all(
          parts.map((part) => commands.noteAudioPath(profileKey, part.audioId)),
        );
        if (live) setAudioPaths(paths.filter((path): path is string => path !== null));
      } catch {
        if (live) setAudioPaths([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [open, profileKey, noteId]);

  return (
    <>
      <div {...stylex.props(styles.row)}>
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          {t("handoff")}
        </Button>
      </div>
      <AgentHandoffDialog
        open={open}
        onOpenChange={setOpen}
        labels={{
          title: t("handoffTitle"),
          description: t("handoffDescription"),
          textLabel: t("handoffTextLabel"),
          copy: t("handoffCopy"),
          copied: t("handoffCopied"),
          close: t("handoffClose"),
          keyLabel: t("handoffKeyLabel"),
          keyHint: t("handoffKeyHint"),
          keyInvalid: t("handoffKeyInvalid"),
          audioOption: t("handoffAudio"),
        }}
        text={edited ?? generated}
        onTextChange={setEdited}
        onCopy={(text) => navigator.clipboard.writeText(text)}
        {...(knownKey === null
          ? { keyField: { value: typedKey, onChange: setTypedKey, valid } }
          : {})}
        {...(audioPaths.length > 0
          ? {
              audioOption: {
                path: audioPaths.join(", "),
                checked: useAudio,
                onCheckedChange: setUseAudio,
              },
            }
          : {})}
      />
    </>
  );
}
