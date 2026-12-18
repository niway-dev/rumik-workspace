import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocumentChoiceDialog } from "./document-choice-dialog";
import type { DocumentCreationPlan, DocumentLinkEntry } from "./editor-document-links";

afterEach(cleanup);

const entry = (id: string, scopeLabel: string, folderLabel?: string): DocumentLinkEntry => ({
  id,
  key: `DOC-${id}`,
  title: "Runbook",
  scopeKey: scopeLabel,
  scopeLabel,
  ...(folderLabel === undefined ? {} : { folderLabel }),
  shared: false,
  duplicateTitle: true,
});

const plan: DocumentCreationPlan = {
  title: "Runbook",
  scopes: [
    { scopeKey: "team:core", label: "Core", folderLabel: "Ops", folderId: "f1" },
    { scopeKey: "user:me", label: "My draft (private)" },
  ],
  selected: 0,
  existing: [entry("2", "Web")],
};

describe("DocumentChoiceDialog", () => {
  it("asks the writer to choose between same-title docs and names where each lives", async () => {
    const onChoose = vi.fn();
    render(
      <DocumentChoiceDialog
        request={{
          kind: "choose",
          title: "Runbook",
          candidates: [entry("2", "Core", "Ops"), entry("3", "Web")],
        }}
        onCancel={vi.fn()}
        onChoose={onChoose}
        onCreate={vi.fn()}
      />,
    );
    expect(await screen.findByText(/Which “Runbook”/)).toBeTruthy();
    const rows = within(screen.getByRole("list", { name: "Docs with this title" })).getAllByRole(
      "button",
    );
    expect(rows[0]!.textContent).toContain("Core · Ops · DOC-2");
    expect(rows[1]!.textContent).toContain("Web · DOC-3");
    await userEvent.click(rows[1]!);
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ id: "3" }));
  });

  it("creates only on confirmation, with the chosen place and an edited title", async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    render(
      <DocumentChoiceDialog
        request={{ kind: "create", intentId: "i1", plan }}
        onCancel={vi.fn()}
        onChoose={vi.fn()}
        onCreate={onCreate}
      />,
    );
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(onCreate).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "  Runbook v2 " } });
    await userEvent.click(screen.getByLabelText(/My draft/));
    await userEvent.click(screen.getByRole("button", { name: "Create and link" }));
    expect(onCreate).toHaveBeenCalledWith({
      intentId: "i1",
      title: "Runbook v2",
      scopeKey: "user:me",
    });
  });

  it("keeps the dialog open with the error and retries with the same intent", async () => {
    const onCreate = vi
      .fn()
      .mockRejectedValueOnce(new Error("Connection lost"))
      .mockResolvedValueOnce(undefined);
    render(
      <DocumentChoiceDialog
        request={{ kind: "create", intentId: "i2", plan }}
        onCancel={vi.fn()}
        onChoose={vi.fn()}
        onCreate={onCreate}
      />,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Create and link" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Connection lost");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
    expect(onCreate.mock.calls[1]![0]).toEqual(onCreate.mock.calls[0]![0]);
  });

  it("finds live exact matches as the title is edited and lets the writer link an existing doc", async () => {
    const onChoose = vi.fn();
    const existingDoc = entry("7", "Core", "Specs");
    render(
      <DocumentChoiceDialog
        request={{
          kind: "create",
          intentId: "i3",
          plan: { ...plan, title: "", existing: [] },
        }}
        onCancel={vi.fn()}
        onChoose={onChoose}
        onCreate={vi.fn()}
        findExisting={(title) => (title.toLowerCase() === "runbook" ? [existingDoc] : [])}
      />,
    );
    fireEvent.change(await screen.findByLabelText("Title"), { target: { value: "Runbook" } });
    const linkExisting = await screen.findByRole("button", { name: /Link existing: Runbook/i });
    await userEvent.click(linkExisting);
    expect(onChoose).toHaveBeenCalledWith(existingDoc);
  });
});
