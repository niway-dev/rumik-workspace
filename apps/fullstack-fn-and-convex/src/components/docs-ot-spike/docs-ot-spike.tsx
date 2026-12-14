import { useConvex, useQuery } from "convex/react";
import { collab } from "prosemirror-collab";
import { EditorContent, Extension, useEditor } from "@tiptap/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { editorExtensions } from "@rumik/markdown";
import {
  createOtSyncController,
  type OtSyncController,
  type OtTransport,
} from "../../lib/docs-ot-spike/ot-sync-controller";
import { DOCS_OT_BATCH } from "../../lib/docs-ot-spike/step-batcher";

/**
 * Dev screen for the Layer 7.0 spike: a Tiptap editor on the guarded OT functions
 * (`docsCollab:*`), a 60 WPM virtual typist, the presence room, and live counters of the calls
 * this tab makes. Open it in 1, 3 and 10 tabs against a dev deployment that has
 * `DOCS_OT_SPIKE=1`, then read the Convex Log Streams for the server side.
 */
type Props = { workspaceId: string; docId: string };
type Session = { otEpoch: number; baseBodyRev: number };
type Counters = { submit: number; getSteps: number; snapshot: number; heartbeat: number };

const HEARTBEAT_MS = 30_000;
// 60 WPM is 5 characters per word, one word per second.
const TYPIST_CHARS_PER_SECOND = 5;

export default function DocsOtSpike({ workspaceId, docId }: Props) {
  const convex = useConvex();
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [batched, setBatched] = useState(true);
  const [typing, setTyping] = useState(false);
  const [counters, setCounters] = useState<Counters>({
    submit: 0,
    getSteps: 0,
    snapshot: 0,
    heartbeat: 0,
  });
  const bump = useCallback((key: keyof Counters) => {
    setCounters((current) => ({ ...current, [key]: current[key] + 1 }));
  }, []);
  const controller = useRef<OtSyncController | null>(null);
  const [snapshot, setSnapshot] = useState<{ content: unknown; version: number } | null>(null);

  // Enter OT: seed the solo row if the document is new, then hand it over to the component.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const existing = await convex.query(api.docsOtSpike.getSpikeDoc, { workspaceId, docId });
        if (existing === null) {
          // Tabs opened together race to seed; the loser's "Already seeded" is fine, it enters next.
          await convex
            .mutation(api.docsOtSpike.seedSpikeDoc, { workspaceId, docId })
            .catch(() => undefined);
        }
        const entered = await convex.mutation(api.docsOtSpike.enterOt, { workspaceId, docId });
        const loaded = await convex.query(api.docsCollab.getSnapshot, {
          workspaceId,
          docId,
          otEpoch: entered.otEpoch,
        });
        if (cancelled || loaded.content === null) return;
        setSnapshot({ content: JSON.parse(loaded.content), version: loaded.version });
        setSession(entered);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [convex, workspaceId, docId]);

  if (error !== null) return <p role="alert">{error}</p>;
  if (session === null || snapshot === null) return <p>Entering the collaborative session...</p>;
  return (
    <Editor
      {...{ workspaceId, docId, session, snapshot, batched, setBatched, typing, setTyping }}
      counters={counters}
      bump={bump}
      controllerRef={controller}
    />
  );
}

type EditorProps = Props & {
  session: Session;
  snapshot: { content: unknown; version: number };
  batched: boolean;
  setBatched: (value: boolean) => void;
  typing: boolean;
  setTyping: (value: boolean) => void;
  counters: Counters;
  bump: (key: keyof Counters) => void;
  controllerRef: { current: OtSyncController | null };
};

function Editor(props: EditorProps) {
  const { workspaceId, docId, session, snapshot, batched, counters, bump, controllerRef } = props;
  const convex = useConvex();
  const clientId = useMemo(() => crypto.randomUUID(), []);
  const latest = useQuery(api.docsCollab.latestVersion, {
    workspaceId,
    docId,
    otEpoch: session.otEpoch,
  });
  const room = useQuery(api.docsPresence.list, { workspaceId, docId });

  const transport = useMemo<OtTransport>(
    () => ({
      submitSteps: (args) => {
        bump("submit");
        return convex.mutation(api.docsCollab.submitSteps, {
          workspaceId,
          docId,
          otEpoch: session.otEpoch,
          ...args,
        });
      },
      getSteps: (version) => {
        bump("getSteps");
        return convex.query(api.docsCollab.getSteps, {
          workspaceId,
          docId,
          otEpoch: session.otEpoch,
          version,
        });
      },
      submitSnapshot: (args) => {
        bump("snapshot");
        return convex.mutation(api.docsCollab.submitSnapshot, {
          workspaceId,
          docId,
          otEpoch: session.otEpoch,
          ...args,
        });
      },
    }),
    [convex, workspaceId, docId, session.otEpoch, bump],
  );

  // The collab plugin is a Tiptap extension so the editor owns its state.
  const collabExtension = useMemo(
    () =>
      Extension.create({
        name: "docsOtCollab",
        addProseMirrorPlugins: () => [collab({ version: snapshot.version, clientID: clientId })],
      }),
    [snapshot.version, clientId],
  );

  const editor = useEditor(
    {
      extensions: [...editorExtensions, collabExtension],
      immediatelyRender: false,
      content: snapshot.content as never,
      onUpdate: () => controllerRef.current?.localChange(),
      onBlur: () => void controllerRef.current?.flushNow(),
    },
    [snapshot.version],
  );

  useEffect(() => {
    if (!editor) return;
    const next = createOtSyncController({
      schema: editor.schema,
      host: { getState: () => editor.state, dispatch: (tr) => editor.view.dispatch(tr) },
      transport,
      batch: batched ? DOCS_OT_BATCH : { quietMs: 0, maxWaitMs: 0 },
      onError: (cause) => console.error("docs-ot-spike", cause),
    });
    controllerRef.current = next;
    return () => {
      void next.flushNow().finally(() => next.dispose());
      controllerRef.current = null;
    };
  }, [editor, transport, batched, controllerRef]);

  useEffect(() => {
    if (typeof latest === "number") controllerRef.current?.remoteVersion(latest);
  }, [latest, controllerRef]);

  // Presence: a 30 s heartbeat and an explicit leave on unmount. No `sendBeacon`: a closed tab is
  // dropped by the component's own timeout.
  useEffect(() => {
    // The component requires a unique session id per room and user: one per mount.
    const sessionId = crypto.randomUUID();
    let sessionToken: string | undefined;
    const beat = () => {
      bump("heartbeat");
      void convex
        .mutation(api.docsPresence.heartbeat, { workspaceId, docId, sessionId })
        .then((result) => {
          sessionToken = result.sessionToken;
        })
        .catch((cause) => console.error("docs-ot-spike presence", cause));
    };
    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    return () => {
      clearInterval(timer);
      if (sessionToken !== undefined) {
        void convex.mutation(api.docsPresence.leave, { workspaceId, sessionToken });
      }
    };
  }, [convex, workspaceId, docId, bump]);

  // The virtual typist: one character at a time at the end of the document.
  useEffect(() => {
    if (!props.typing || !editor) return;
    const timer = setInterval(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, "x");
    }, 1_000 / TYPIST_CHARS_PER_SECOND);
    return () => clearInterval(timer);
  }, [props.typing, editor]);

  return (
    <main style={{ padding: 16, fontFamily: "sans-serif", display: "grid", gap: 12 }}>
      <h1>Docs OT spike (layer 7.0)</h1>
      <p>
        Epoch {session.otEpoch}, base body rev {session.baseBodyRev}, document {docId}. Version{" "}
        {typeof latest === "number" ? latest : "?"}.
      </p>
      <label>
        <input
          type="checkbox"
          checked={batched}
          onChange={(event) => props.setBatched(event.target.checked)}
        />{" "}
        Batch steps (400 ms quiet / 1,000 ms max wait)
      </label>
      <label>
        <input
          type="checkbox"
          checked={props.typing}
          onChange={(event) => props.setTyping(event.target.checked)}
        />{" "}
        Virtual typist (60 WPM)
      </label>
      <p data-testid="counters">
        This tab: {counters.submit} submitSteps, {counters.getSteps} getSteps, {counters.snapshot}{" "}
        submitSnapshot, {counters.heartbeat} heartbeats.
      </p>
      <p data-testid="presence">
        In the room: {Array.isArray(room) ? room.filter((entry) => entry.online).length : "?"}
      </p>
      <EditorContent editor={editor} />
    </main>
  );
}
