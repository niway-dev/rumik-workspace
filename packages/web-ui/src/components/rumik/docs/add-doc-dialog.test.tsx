import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { SpecDocCandidate } from "@rumik/domain/docs";
import { expectNoAxeViolations, expectOverlayContract } from "../../../testing";
import { AddDocDialog, type AddDocDialogProps, type IssueDocCreate } from "./add-doc-dialog";

const doc = (
  number: number,
  title: string,
  extra: Partial<SpecDocCandidate> = {},
): SpecDocCandidate => ({
  id: `d${number}`,
  key: `DOC-${number}`,
  title,
  source: "team",
  teamId: "t1",
  folderPath: ["Specs"],
  tags: [],
  ...extra,
});

const candidates: SpecDocCandidate[] = [
  doc(1, "Tiered sync", { tags: ["sync"] }),
  doc(2, "Why we left CRDTs", { folderPath: ["ADRs"], tags: ["adr"] }),
  doc(3, "Conflict policy", { tags: ["sync"] }),
  doc(4, "Handbook", { source: "workspace", teamId: undefined, folderPath: ["Handbook"] }),
];

const teamNames = { t1: "Dev" };

const renderDialog = (props: Partial<AddDocDialogProps> = {}) => {
  const onSave = vi.fn();
  const element = (next: Partial<AddDocDialogProps>) => (
    <AddDocDialog
      candidates={candidates}
      state={{ specDocId: null, docIds: [] }}
      teamNames={teamNames}
      teamId="t1"
      workspaceSlug="acme"
      onSave={onSave}
      {...props}
      {...next}
    />
  );
  const view = render(element({}));
  const update = (next: Partial<AddDocDialogProps>) => view.rerender(element(next));
  return { ...view, update, onSave: props.onSave ?? onSave };
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};

const newInDev = () => screen.getByRole("button", { name: "New document in Dev" });

const openDialog = async (user = userEvent.setup()) => {
  await user.click(screen.getByRole("button", { name: "Add document" }));
  const search = await screen.findByRole("combobox");
  await waitFor(() => expect(search).toHaveFocus());
  return { user, search };
};

const option = (title: string) => screen.getByRole("option", { name: new RegExp(title) });
const entry = (name: string) =>
  screen.getByRole("button", { name: new RegExp(`^${name}\\s*\\d+$`) });
const activeRow = () =>
  document.getElementById(screen.getByRole("combobox").getAttribute("aria-activedescendant") ?? "");

const create = (extra: Partial<IssueDocCreate> = {}): IssueDocCreate => ({
  disabledReason: null,
  run: vi.fn(async ({ title }) => ({ docId: "new", title })),
  ...extra,
});

describe("AddDocDialog: choosing", () => {
  it("is a multi-select list with focus in the search box", async () => {
    renderDialog();
    await openDialog();
    expect(screen.getByRole("listbox")).toHaveAttribute("aria-multiselectable", "true");
    expect(screen.getByRole("group", { name: /^Dev/ })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Workspace" })).toBeInTheDocument();
  });

  it("keeps ticks across entries and searches, in the order they were made", async () => {
    const { onSave } = renderDialog();
    const { user, search } = await openDialog();
    await user.click(option("Why we left CRDTs"));
    await user.click(entry("Workspace"));
    await user.click(option("Handbook"));
    await user.click(entry("sync"));
    await user.type(search, "conflict");
    await user.click(option("Conflict policy"));
    await user.clear(search);
    await user.click(entry("All"));
    expect(option("Why we left CRDTs")).toHaveAttribute("aria-selected", "true");
    expect(option("Handbook")).toHaveAttribute("aria-selected", "true");
    await user.click(screen.getByRole("button", { name: "Add 3 documents" }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({ specDocId: "d2", docIds: ["d4", "d3"] });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows attached documents ticked, disabled and marked", async () => {
    const { onSave } = renderDialog({ state: { specDocId: "d1", docIds: [] } });
    const { user } = await openDialog();
    const attached = option("Tiered sync");
    expect(attached).toHaveAttribute("aria-selected", "true");
    expect(attached).toHaveAttribute("aria-disabled", "true");
    expect(within(attached).getByText("Attached")).toBeInTheDocument();
    await user.click(attached);
    expect(screen.getByRole("button", { name: "Add documents" })).toBeDisabled();
    await user.click(option("Handbook"));
    await user.click(screen.getByRole("button", { name: "Add 1 document" }));
    expect(onSave).toHaveBeenCalledWith({ docIds: ["d4"] });
  });

  it("blocks ticks past the limit and says why", async () => {
    const docIds = Array.from({ length: 19 }, (_, index) => `other${index}`);
    const { onSave } = renderDialog({ state: { specDocId: "spec", docIds } });
    const { user } = await openDialog();
    expect(screen.queryByText(/at most 20/)).toBeNull();
    await user.click(option("Tiered sync"));
    expect(screen.getByText(/at most 20/)).toBeInTheDocument();
    expect(option("Handbook")).toHaveAttribute("aria-disabled", "true");
    await user.click(option("Handbook"));
    expect(option("Handbook")).toHaveAttribute("aria-selected", "false");
    await user.click(screen.getByRole("button", { name: "Add 1 document" }));
    expect(onSave).toHaveBeenCalledWith({ docIds: [...docIds, "d1"] });
  });
});

describe("AddDocDialog: capacity and availability", () => {
  const others = (length: number) => Array.from({ length }, (_, index) => `other${index}`);

  it("unticks what no longer fits and says so", async () => {
    const { update, onSave } = renderDialog({ state: { specDocId: "spec", docIds: others(18) } });
    const { user } = await openDialog();
    await user.click(option("Tiered sync"));
    await user.click(option("Handbook"));

    update({ state: { specDocId: "spec", docIds: others(19) } });
    expect(option("Tiered sync")).toHaveAttribute("aria-selected", "true");
    expect(option("Handbook")).toHaveAttribute("aria-selected", "false");
    expect(screen.getByText(/1 document was unticked/)).toHaveTextContent(/at most 20/);
    await user.click(screen.getByRole("button", { name: "Add 1 document" }));
    expect(onSave).toHaveBeenCalledWith({ docIds: [...others(19), "d1"] });
  });

  it("says why nothing is left to add, even with no row in sight", async () => {
    const { update } = renderDialog({ state: { specDocId: "spec", docIds: others(19) } });
    const { user, search } = await openDialog();
    await user.click(option("Tiered sync"));
    await user.type(search, "nothing like this");

    update({ state: { specDocId: "spec", docIds: others(20) } });
    expect(screen.getByText(/1 document was unticked/)).toHaveTextContent(/at most 20/);
    expect(screen.getByRole("button", { name: "Add documents" })).toBeDisabled();
  });

  it("closes for good when it is disabled", async () => {
    const { update } = renderDialog();
    const { user, search } = await openDialog();
    await user.click(option("Handbook"));
    await user.type(search, "sync");

    update({ disabled: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    update({ disabled: false });
    expect(screen.queryByRole("dialog")).toBeNull();
    const reopened = await openDialog(user);
    expect(reopened.search).toHaveValue("");
    expect(option("Handbook")).toHaveAttribute("aria-selected", "false");
  });
});

describe("AddDocDialog: keys", () => {
  it("moves with Up and Down, ticks with Enter and skips attached rows", async () => {
    renderDialog({ state: { specDocId: "d1", docIds: [] } });
    const { user, search } = await openDialog();
    expect(activeRow()).toHaveTextContent("Why we left CRDTs");
    await user.keyboard("{ArrowUp}");
    expect(activeRow()).toHaveTextContent("Why we left CRDTs");
    await user.keyboard("{ArrowDown}");
    expect(activeRow()).toHaveTextContent("Conflict policy");
    await user.keyboard("{Enter}");
    expect(option("Conflict policy")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");
    expect(option("Conflict policy")).toHaveAttribute("aria-selected", "false");
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(activeRow()).toHaveTextContent("Handbook");
    await user.keyboard("{ArrowUp}");
    expect(activeRow()).toHaveTextContent("Conflict policy");
    expect(search).toHaveFocus();
  });

  it.each(["{Meta>}{Enter}{/Meta}", "{Control>}{Enter}{/Control}"])(
    "adds with %s",
    async (keys) => {
      const { onSave } = renderDialog();
      const { user } = await openDialog();
      await user.keyboard("{Enter}");
      await user.keyboard(keys);
      expect(onSave).toHaveBeenCalledWith({ specDocId: "d2" });
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("does nothing on Cmd+Enter with nothing ticked", async () => {
    const { onSave } = renderDialog();
    const { user } = await openDialog();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("closes with Escape, returns focus and forgets the ticks", async () => {
    renderDialog();
    const { user } = await openDialog();
    await user.keyboard("{Enter}{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Add document" })).toHaveFocus());
    await openDialog(user);
    expect(screen.getByRole("button", { name: "Add documents" })).toBeDisabled();
  });

  it("keeps the keyboard contract of an overlay", async () => {
    renderDialog({ create: create() });
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/docs/add-doc-dialog.tsx",
      trigger: () => screen.getByRole("button", { name: "Add document" }),
      overlay: () => screen.queryByRole("dialog"),
    });
  });

  it("has no axe violations with rows ticked and attached", async () => {
    renderDialog({ state: { specDocId: "d1", docIds: [] }, create: create() });
    const { user } = await openDialog();
    await user.keyboard("{Enter}");
    await expectNoAxeViolations(screen.getByRole("dialog"));
  });
});

describe("AddDocDialog: empty results", () => {
  it("offers All when only the entry is empty, keeping the search", async () => {
    renderDialog({ create: create() });
    const { user, search } = await openDialog();
    await user.click(entry("Workspace"));
    await user.type(search, "sync");
    expect(screen.getByText("Nothing in Workspace.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Create/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "2 results in All" }));
    expect(search).toHaveValue("sync");
    expect(search).toHaveFocus();
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("offers to create only when All is empty", async () => {
    renderDialog({ create: create() });
    const { user, search } = await openDialog();
    await user.type(search, "Retry policy");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("button", { name: /Create .*Retry policy/ })).toBeEnabled();
  });

  it("says a pasted link cannot be attached, without saying whether it exists", async () => {
    renderDialog({ create: create() });
    const { user, search } = await openDialog();
    await user.click(search);
    await user.paste("https://app.rumik.dev/w/acme/docs?doc=secret");
    expect(screen.getByText("This document can't be attached to this issue")).toBeInTheDocument();
    expect(screen.queryByRole("option")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Create/ })).toBeNull();
  });
});

describe("AddDocDialog: creating", () => {
  it("creates with the searched title, attaches once the server has it and closes", async () => {
    let confirm!: (doc: { docId: string; title: string }) => void;
    const run = vi.fn(
      () => new Promise<{ docId: string; title: string }>((resolve) => (confirm = resolve)),
    );
    const { onSave } = renderDialog({
      state: { specDocId: "d1", docIds: [] },
      create: create({ run }),
    });
    const { user, search } = await openDialog();
    await user.type(search, "Retry policy");
    await user.click(screen.getByRole("button", { name: "New document in Dev" }));
    expect(run).toHaveBeenCalledWith({ intentId: expect.any(String), title: "Retry policy" });
    expect(screen.getByRole("button", { name: "New document in Dev" })).toBeDisabled();
    expect(onSave).not.toHaveBeenCalled();
    confirm({ docId: "new", title: "Retry policy" });
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ docIds: ["new"] }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("creates an untitled document with no search text", async () => {
    const run = vi.fn(async () => ({ docId: "new", title: "" }));
    const { onSave } = renderDialog({ create: create({ run }) });
    const { user } = await openDialog();
    await user.click(screen.getByRole("button", { name: "New document in Dev" }));
    expect(run).toHaveBeenCalledWith({ intentId: expect.any(String), title: "" });
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ specDocId: "new" }));
  });

  it("retries a failed create with the same intent", async () => {
    const run = vi
      .fn<IssueDocCreate["run"]>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ docId: "new", title: "" });
    const { onSave } = renderDialog({ create: create({ run }) });
    const { user } = await openDialog();
    await user.click(screen.getByRole("button", { name: "New document in Dev" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not/i);
    expect(onSave).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "New document in Dev" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(run.mock.calls[1]?.[0].intentId).toBe(run.mock.calls[0]?.[0].intentId);
  });

  it.each([
    ["a rejected save", () => Promise.reject(new Error("no"))],
    ["a save that answers false", () => Promise.resolve(false)],
  ])("says the document was created and offers to attach it again after %s", async (_c, fail) => {
    const onSave = vi.fn<AddDocDialogProps["onSave"]>().mockImplementationOnce(fail);
    const run = vi.fn(async ({ title }: { title: string }) => ({ docId: "new", title }));
    renderDialog({ state: { specDocId: "d1" }, create: create({ run }), onSave });
    const { user, search } = await openDialog();
    await user.type(search, "Retry policy");
    await user.click(screen.getByRole("button", { name: "New document in Dev" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Retry policy");
    await user.click(screen.getByRole("button", { name: "Attach it again" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenLastCalledWith({ docIds: ["new"] });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("keeps the other ticks after creating", async () => {
    const { onSave } = renderDialog({ state: { specDocId: "d1" }, create: create() });
    const { user } = await openDialog();
    await user.click(option("Handbook"));
    await user.click(screen.getByRole("button", { name: "New document in Dev" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ docIds: ["new"] }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(option("Handbook")).toHaveAttribute("aria-selected", "true");
  });

  it.each([
    ["offline", /offline/i],
    ["draft", /draft/i],
    ["noAccess", /Dev/],
  ] as const)("is disabled with its reason: %s", async (disabledReason, reason) => {
    const run = vi.fn();
    renderDialog({ create: create({ disabledReason, run }) });
    const { user } = await openDialog();
    const button = screen.getByRole("button", { name: "New document in Dev" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(reason);
    await user.click(button);
    expect(run).not.toHaveBeenCalled();
    await user.click(option("Tiered sync"));
    expect(screen.getByRole("button", { name: "Add 1 document" })).toBeEnabled();
  });

  it("keeps Add off until the created document is attached", async () => {
    const created = deferred<{ docId: string; title: string }>();
    const saved = deferred<void>();
    const onSave = vi.fn<AddDocDialogProps["onSave"]>(() => saved.promise);
    renderDialog({
      state: { specDocId: "d1" },
      create: create({ run: () => created.promise }),
      onSave,
    });
    const { user, search } = await openDialog();
    await user.click(option("Handbook"));
    await user.click(newInDev());
    const add = () => screen.getByRole("button", { name: "Add 1 document" });
    expect(add()).toBeDisabled();
    await user.click(search);
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSave).not.toHaveBeenCalled();

    created.resolve({ docId: "new", title: "" });
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ docIds: ["new"] }));
    expect(add()).toBeDisabled();
    expect(newInDev()).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSave).toHaveBeenCalledTimes(1);

    saved.resolve();
    await waitFor(() => expect(add()).toBeEnabled());
  });

  it("keeps the ticks made while the document was being created", async () => {
    const created = deferred<{ docId: string; title: string }>();
    const { onSave } = renderDialog({
      state: { specDocId: "d1" },
      create: create({ run: () => created.promise }),
    });
    const { user } = await openDialog();
    await user.click(newInDev());
    await user.click(option("Handbook"));
    created.resolve({ docId: "new", title: "" });
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ docIds: ["new"] }));
    await waitFor(() => expect(newInDev()).toBeEnabled());
    expect(option("Handbook")).toHaveAttribute("aria-selected", "true");
  });

  it("starts no second create while it attaches again", async () => {
    const saved = deferred<void>();
    const onSave = vi
      .fn<AddDocDialogProps["onSave"]>()
      .mockRejectedValueOnce(new Error("no"))
      .mockImplementationOnce(() => saved.promise);
    const run = vi.fn(async () => ({ docId: "new", title: "" }));
    renderDialog({ state: { specDocId: "d1" }, create: create({ run }), onSave });
    const { user } = await openDialog();
    await user.click(option("Handbook"));
    await user.click(newInDev());
    await user.click(await screen.findByRole("button", { name: "Attach it again" }));
    expect(newInDev()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add 1 document" })).toBeDisabled();
    await user.click(newInDev());
    expect(run).toHaveBeenCalledTimes(1);
    saved.resolve();
    await waitFor(() => expect(newInDev()).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Attach it again" })).toBeNull();
  });

  it("forgets a failed create once closed, but not a document left unattached", async () => {
    const run = vi
      .fn<IssueDocCreate["run"]>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ docId: "new", title: "" });
    const onSave = vi.fn<AddDocDialogProps["onSave"]>().mockRejectedValue(new Error("no"));
    renderDialog({ create: create({ run }), onSave });
    const { user } = await openDialog();
    await user.click(newInDev());
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openDialog(user);
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(newInDev());
    await screen.findByRole("button", { name: "Attach it again" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openDialog(user);
    expect(screen.getByRole("button", { name: "Attach it again" })).toBeInTheDocument();
  });

  it("closes the dialog with the X", async () => {
    renderDialog();
    await openDialog();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
