import * as stylex from "@stylexjs/stylex";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useState } from "react";
import { editorExtensions } from "@rumik/markdown";
import { useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Avatar,
  Button,
  Chip,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  PriorityIcon,
  StatusGlyph,
  priorityName,
  type Priority,
} from "@rumik/web-ui";
import type { ItemView, StatusView } from "./replica-view";

const styles = stylex.create({
  drawer: {
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flex: "0 0 380px",
    flexDirection: "column",
    minWidth: 0,
    overflowY: "auto",
  },
  head: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexShrink: 0,
    gap: "8px",
    height: "44px",
    justifyContent: "space-between",
    paddingInline: "16px",
  },
  key: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  body: { display: "flex", flexDirection: "column", gap: "16px", padding: "20px" },
  title: { fontSize: "18px", fontWeight: 500, margin: 0, overflowWrap: "anywhere" },
  props: { display: "grid", gap: "8px 12px", gridTemplateColumns: "84px 1fr", margin: 0 },
  label: { alignItems: "center", color: v5.ink3, display: "flex", fontSize: "12.5px", margin: 0 },
  value: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    fontSize: "13px",
    gap: "6px",
    margin: 0,
  },
  sectionTitle: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  error: { color: v5.danger, fontSize: "12.5px", margin: 0 },
  muted: { color: v5.ink2, fontSize: "12.5px", margin: 0 },
  doc: { color: v5.ink, fontSize: "13.5px", lineHeight: 1.55, userSelect: "text" },
});

const PRIORITIES: Priority[] = [0, 1, 2, 3, 4];

export type IssuePatch = { statusId?: string; priority?: number };

/** `undefined` while the body is being read, `null` when it is not on this device. */
type Body = { content: unknown } | null | undefined;

/** The body of one issue: the local row when fresh, a fetch when online and stale (engine rules). */
function useIssueBody(issueId: string, skip: boolean): Body {
  const { engine } = useSyncEngine();
  // A body that was not on this device is asked for again when the connection comes back.
  const online = useSyncStatus().state !== "offline";
  const [state, setState] = useState<{ id: string; body: Body }>({ id: issueId, body: undefined });
  useEffect(() => {
    if (skip) return;
    let current = true;
    engine
      .openBody(issueId)
      .catch(() => null)
      .then((body) => {
        if (current) setState({ id: issueId, body });
      });
    return () => {
      current = false;
    };
  }, [engine, issueId, skip, online]);
  if (skip) return null;
  return state.id === issueId ? state.body : undefined;
}

function ReadOnlyDoc({ content }: { content: unknown }) {
  const editor = useEditor({
    extensions: editorExtensions,
    content: content as never,
    editable: false,
    immediatelyRender: false,
  });
  return <EditorContent editor={editor} {...stylex.props(styles.doc)} />;
}

/**
 * The right-hand peek of one issue. Status and priority change through `onChange` (the screen
 * writes them through the engine); the body is the one read-only part: there is no editor here.
 */
export function IssuePeek({
  item,
  statuses,
  onChange,
  onClose,
  error,
}: {
  item: ItemView;
  statuses: StatusView[];
  onChange(patch: IssuePatch): void;
  onClose(): void;
  /** A failed save, shown above the properties. */
  error: string | null;
}) {
  // A create the server has not accepted has no body to download.
  const body = useIssueBody(item.id, item.unsynced);
  return (
    <aside
      aria-label="Issue peek"
      onKeyDown={(event) => {
        // The menus portal out of the drawer but bubble through it: their own Esc is not ours.
        const target = event.target as HTMLElement;
        if (event.key === "Escape" && !event.defaultPrevented && !target.closest('[role="menu"]')) {
          onClose();
        }
      }}
      {...stylex.props(styles.drawer)}
    >
      <div {...stylex.props(styles.head)}>
        <span {...stylex.props(styles.key)}>{item.issueKey ?? "DRAFT"}</span>
        <Button variant="ghost" size="icon-sm" aria-label="Close peek" onClick={onClose}>
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            aria-hidden
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          >
            <path d="M3 3l8 8M11 3l-8 8" />
          </svg>
        </Button>
      </div>
      <div {...stylex.props(styles.body)}>
        <h2 {...stylex.props(styles.title)}>{item.title}</h2>
        {error === null ? null : (
          <p role="alert" {...stylex.props(styles.error)}>
            {error}
          </p>
        )}
        <dl {...stylex.props(styles.props)}>
          <dt {...stylex.props(styles.label)}>Status</dt>
          <dd {...stylex.props(styles.value)}>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="ghost" size="sm" aria-label={`Status: ${item.statusName}`} />
                }
              >
                <StatusGlyph
                  category={item.statusCategory}
                  label={item.statusName}
                  specReview={item.specReview}
                />
                {item.statusName}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {statuses.map((status) => (
                  <DropdownMenuItem
                    key={status.id}
                    onClick={() => status.id !== item.statusId && onChange({ statusId: status.id })}
                  >
                    {status.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </dd>

          <dt {...stylex.props(styles.label)}>Priority</dt>
          <dd {...stylex.props(styles.value)}>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Priority: ${priorityName(item.priority)}`}
                  />
                }
              >
                <PriorityIcon priority={item.priority} />
                {priorityName(item.priority)}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {PRIORITIES.map((value) => (
                  <DropdownMenuItem
                    key={value}
                    onClick={() => value !== item.priority && onChange({ priority: value })}
                  >
                    {priorityName(value)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </dd>

          <dt {...stylex.props(styles.label)}>Assignee</dt>
          <dd {...stylex.props(styles.value)}>
            <Avatar name={item.assigneeName} />
            {item.assigneeName ?? "Unassigned"}
          </dd>

          <dt {...stylex.props(styles.label)}>Labels</dt>
          <dd {...stylex.props(styles.value)}>
            {item.labels.length === 0 ? (
              <span {...stylex.props(styles.muted)}>None</span>
            ) : (
              item.labels.map((label, index) => (
                <Chip key={`${label.name}-${index}`} dotColor={label.color}>
                  {label.name}
                </Chip>
              ))
            )}
          </dd>
        </dl>

        <h3 {...stylex.props(styles.sectionTitle)}>Description</h3>
        {item.unsynced ? (
          <p {...stylex.props(styles.muted)}>No description yet.</p>
        ) : body === undefined ? (
          <p {...stylex.props(styles.muted)}>Loading description…</p>
        ) : body === null ? (
          <p {...stylex.props(styles.muted)}>Description not downloaded yet.</p>
        ) : (
          <ReadOnlyDoc key={item.id} content={body.content} />
        )}
      </div>
    </aside>
  );
}
