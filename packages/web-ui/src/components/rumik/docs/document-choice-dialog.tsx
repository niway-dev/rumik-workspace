import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import {
  type DocumentCreateRequest,
  type DocumentCreationPlan,
  type DocumentLinkEntry,
} from "./editor-document-links";

/** What the writer is asked: which of several docs a pending link means, or to confirm a new one. */
export type DocumentChoiceRequest =
  | { kind: "choose"; title: string; candidates: DocumentLinkEntry[] }
  | { kind: "create"; intentId: string; plan: DocumentCreationPlan };

type Props = {
  request: DocumentChoiceRequest | null;
  /** The writer dismissed the dialog without choosing. */
  onCancel(): void;
  onChoose(entry: DocumentLinkEntry): void;
  /** Creates the doc. A rejection keeps the dialog open with its message so the writer can retry. */
  onCreate(request: DocumentCreateRequest): Promise<void>;
  /** Optional live lookup for exact title matches as the writer edits the title in the preview. */
  findExisting?(title: string): DocumentLinkEntry[];
};

const styles = stylex.create({
  list: { listStyle: "none", margin: 0, padding: 0 },
  option: {
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: radii.chip,
    borderWidth: 0,
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    paddingBlock: "6px",
    paddingInline: "8px",
    textAlign: "start",
    width: "100%",
  },
  where: { color: v5.ink3, fontSize: typeScale.small },
  label: { display: "flex", flexDirection: "column", gap: "6px", marginBlock: "8px" },
  twins: { marginBlock: "6px" },
  twinsNote: { marginBlockEnd: "4px", marginBlockStart: 0 },
  link: {
    backgroundColor: "transparent",
    borderWidth: 0,
    color: v5.ink,
    cursor: { default: "pointer", ":disabled": "default" },
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    paddingBlock: "2px",
    paddingInline: 0,
    textAlign: "start",
    textDecorationLine: "underline",
  },
  fieldset: { borderWidth: 0, marginBlock: "8px", marginInline: 0, padding: 0 },
  scope: { display: "block" },
  actions: { display: "flex", gap: "8px", justifyContent: "flex-end", marginBlockStart: "12px" },
});

const where = (entry: DocumentLinkEntry) =>
  [entry.scopeLabel, entry.folderLabel, entry.key].filter(Boolean).join(" · ");

/**
 * The writer's decision for a pending `[[Title]]` link: pick one of several docs with the same
 * title (each row names its team, folder and key), or confirm creating a new one with its title,
 * place and visibility shown. Nothing is created until the writer confirms here; a failed attempt
 * stays on screen and the retry carries the same intent id.
 */
export function DocumentChoiceDialog({
  request,
  onCancel,
  onChoose,
  onCreate,
  findExisting,
}: Props) {
  return (
    <Dialog open={request !== null} onOpenChange={(open) => (open ? undefined : onCancel())}>
      <DialogContent>
        {request?.kind === "choose" ? (
          <>
            <DialogHeader>
              <DialogTitle>Which “{request.title}”?</DialogTitle>
              <DialogDescription>
                More than one doc you can read has this title. Choose the one to link.
              </DialogDescription>
            </DialogHeader>
            <ul aria-label="Docs with this title" {...stylex.props(styles.list)}>
              {request.candidates.map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => onChoose(entry)}
                    {...stylex.props(styles.option)}
                  >
                    {entry.title === "" ? "Untitled" : entry.title}{" "}
                    <small {...stylex.props(styles.where)}>{where(entry)}</small>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : request?.kind === "create" ? (
          <CreateForm
            key={request.intentId}
            request={request}
            onCancel={onCancel}
            onChoose={onChoose}
            onCreate={onCreate}
            findExisting={findExisting}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function CreateForm({
  request,
  onCancel,
  onChoose,
  onCreate,
  findExisting,
}: {
  request: Extract<DocumentChoiceRequest, { kind: "create" }>;
  onCancel(): void;
  onChoose(entry: DocumentLinkEntry): void;
  onCreate(request: DocumentCreateRequest): Promise<void>;
  findExisting?(title: string): DocumentLinkEntry[];
}) {
  const { plan, intentId } = request;
  const [title, setTitle] = useState(plan.title);
  const [selected, setSelected] = useState(plan.selected);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scope = plan.scopes[selected] ?? plan.scopes[0];
  const wanted = title.replace(/\s+/g, " ").trim();
  const twins =
    wanted === ""
      ? []
      : findExisting !== undefined
        ? findExisting(wanted)
        : plan.existing.filter(
            (entry) => entry.title.trim().toLowerCase() === wanted.toLowerCase(),
          );

  const submit = () => {
    if (busy || scope === undefined || wanted === "") return;
    setBusy(true);
    setError(null);
    onCreate({
      intentId,
      title: wanted,
      scopeKey: scope.scopeKey,
      ...(scope.folderId === undefined ? {} : { folderId: scope.folderId }),
    }).then(
      () => setBusy(false),
      (failure: unknown) => {
        setBusy(false);
        setError(failure instanceof Error ? failure.message : "Could not create the doc.");
      },
    );
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>Create a new doc</DialogTitle>
        <DialogDescription>
          Nothing is created until you confirm. The link is added once the doc exists.
        </DialogDescription>
      </DialogHeader>
      <label {...stylex.props(styles.label)}>
        Title
        <Input
          autoFocus
          value={title}
          readOnly={busy}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      {twins.length > 0 ? (
        <div role="status" {...stylex.props(styles.twins)}>
          <p {...stylex.props(styles.twinsNote)}>
            {twins.length === 1
              ? "A doc with this title already exists"
              : "Docs with this title already exist"}
            : {twins.map(where).join("; ")}.
          </p>
          <ul {...stylex.props(styles.list)}>
            {twins.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onChoose(entry)}
                  {...stylex.props(styles.link)}
                >
                  Link existing: {entry.title === "" ? "Untitled" : entry.title} ({where(entry)})
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <fieldset {...stylex.props(styles.fieldset)}>
        <legend>Where it lives</legend>
        {plan.scopes.map((option, index) => (
          <label key={option.scopeKey} {...stylex.props(styles.scope)}>
            <input
              type="radio"
              name={`scope-${intentId}`}
              checked={index === selected}
              disabled={busy}
              onChange={() => setSelected(index)}
            />{" "}
            {option.label}
            {option.folderLabel === undefined ? "" : ` · ${option.folderLabel}`}
          </label>
        ))}
      </fieldset>
      {error === null ? null : <p role="alert">{error}</p>}
      <div {...stylex.props(styles.actions)}>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || wanted === ""}>
          {error === null ? "Create and link" : "Try again"}
        </Button>
      </div>
    </form>
  );
}
