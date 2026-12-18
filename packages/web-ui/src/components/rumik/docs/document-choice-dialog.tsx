import { useState } from "react";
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
            <ul
              aria-label="Docs with this title"
              style={{ listStyle: "none", margin: 0, padding: 0 }}
            >
              {request.candidates.map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => onChoose(entry)}
                    style={{
                      background: "none",
                      border: 0,
                      cursor: "pointer",
                      font: "inherit",
                      padding: "6px 0",
                      textAlign: "left",
                      width: "100%",
                    }}
                  >
                    {entry.title === "" ? "Untitled" : entry.title} <small>{where(entry)}</small>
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
      <label style={{ display: "block", margin: "8px 0" }}>
        Title
        <input
          autoFocus
          value={title}
          readOnly={busy}
          onChange={(event) => setTitle(event.target.value)}
          style={{ boxSizing: "border-box", font: "inherit", padding: "6px 8px", width: "100%" }}
        />
      </label>
      {twins.length > 0 ? (
        <div role="status" style={{ margin: "6px 0" }}>
          <p style={{ margin: "0 0 4px" }}>
            {twins.length === 1
              ? "A doc with this title already exists"
              : "Docs with this title already exist"}
            : {twins.map(where).join("; ")}.
          </p>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {twins.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onChoose(entry)}
                  style={{
                    background: "none",
                    border: 0,
                    cursor: "pointer",
                    font: "inherit",
                    padding: "2px 0",
                    textAlign: "left",
                    textDecoration: "underline",
                  }}
                >
                  Link existing: {entry.title === "" ? "Untitled" : entry.title} ({where(entry)})
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <fieldset style={{ border: 0, margin: "8px 0", padding: 0 }}>
        <legend>Where it lives</legend>
        {plan.scopes.map((option, index) => (
          <label key={option.scopeKey} style={{ display: "block" }}>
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
      <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "12px" }}>
        <button type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" disabled={busy || wanted === ""}>
          {error === null ? "Create and link" : "Try again"}
        </button>
      </div>
    </form>
  );
}
