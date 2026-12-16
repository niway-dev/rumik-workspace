import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DocumentCreationLedger,
  type DocumentCreateRequest,
  type DocumentCreateResult,
  type DocumentLinkInput,
} from "./editor-document-links";
import { useDocumentLinks, type DocumentLinksHost } from "./use-document-links";

afterEach(cleanup);

const input: DocumentLinkInput = {
  source: { docId: "src", scopeKey: "team:core", folderId: "f1" },
  docs: [
    { id: "src", number: 1, scopeKey: "team:core", title: "Source" },
    { id: "a", number: 2, scopeKey: "team:core", title: "Runbook" },
    { id: "b", number: 3, scopeKey: "team:web", title: "Runbook" },
    { id: "c", number: 4, scopeKey: "ws", title: "Release plan" },
  ],
  grants: [],
  folders: [{ id: "f1", scopeKey: "team:core", name: "Ops" }],
  teamIds: ["core", "web"],
  teamNames: { core: "Core", web: "Web" },
  scopeLabel: (scopeKey) =>
    ({ ws: "Workspace", "team:core": "Core", "team:web": "Web" })[scopeKey] ?? "Team",
};

function setup(overrides: { canWrite?: boolean; fail?: boolean; hold?: Promise<void> } = {}) {
  let next = 0;
  const newId = () => `id${++next}`;
  const ledger = new DocumentCreationLedger(newId);
  const sent: DocumentCreateRequest[] = [];
  let failures = overrides.fail === true ? 1 : 0;
  const notify = vi.fn();
  const openDoc = vi.fn();
  const host: { current: DocumentLinksHost | null } = { current: null };
  function Harness() {
    host.current = useDocumentLinks({
      input,
      ready: true,
      canWrite: overrides.canWrite ?? true,
      sourceScopeWritable: true,
      draftScopeKey: "user:me",
      newId,
      createLinkedDoc: (request) =>
        ledger.run(request, async (ids, req): Promise<DocumentCreateResult> => {
          sent.push(req);
          await overrides.hold;
          if (failures-- > 0) throw new Error("network");
          return { docId: ids.docId, key: "DOC-40", title: req.title, scopeKey: req.scopeKey };
        }),
      createdForIntent: (intentId) => ledger.created(intentId),
      openDoc,
      notify,
      errorMessage: (error) => (error instanceof Error ? error.message : "failed"),
    });
    return <>{host.current.dialog}</>;
  }
  render(<Harness />);
  return { host, sent, notify, openDoc };
}

describe("useDocumentLinks", () => {
  it("resolves a unique ghost without asking", async () => {
    const { host, sent } = setup();
    await expect(host.current!.resolveGhostLink("Release plan")).resolves.toBe("DOC-4");
    expect(sent).toHaveLength(0);
  });

  it("asks the writer to choose between same-title docs", async () => {
    const { host } = setup();
    let answer: Promise<string | null> | undefined;
    act(() => {
      answer = host.current!.resolveGhostLink("Runbook");
    });
    const list = await screen.findByRole("list", { name: "Docs with this title" });
    await userEvent.click(within(list).getAllByRole("button")[1]!);
    await expect(answer).resolves.toBe("DOC-3");
  });

  it("creates a missing target only after confirmation, and retries a lost response once", async () => {
    const { host, sent } = setup({ fail: true });
    let answer: Promise<string | null> | undefined;
    act(() => {
      answer = host.current!.resolveGhostLink("Brand new");
    });
    await screen.findByText("Create a new doc");
    expect(sent).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Create and link" }));
    expect((await screen.findByRole("alert")).textContent).toBe("network");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect(answer).resolves.toBe("DOC-40");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toMatchObject({ title: "Brand new", scopeKey: "team:core", folderId: "f1" });
  });

  it("answers null when the writer cancels", async () => {
    const { host, sent } = setup();
    let answer: Promise<string | null> | undefined;
    act(() => {
      answer = host.current!.resolveGhostLink("Brand new");
    });
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await expect(answer).resolves.toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("ignores Escape while a confirmed creation is in flight, then links the created doc", async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, sent } = setup({ hold });
    let answer: Promise<string | null> | undefined;
    act(() => {
      answer = host.current!.resolveGhostLink("Brand new");
    });
    await userEvent.click(await screen.findByRole("button", { name: "Create and link" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await userEvent.keyboard("{Escape}");
    expect(screen.getByText("Create a new doc")).toBeTruthy();
    await act(async () => {
      release();
    });
    await expect(answer).resolves.toBe("DOC-40");
    expect(host.current!.viewProps.documentCreation.takeCreated("DOC-40")).toMatchObject({
      docId: expect.any(String),
    });
  });

  it("offers recovery to the created doc when the insertion fails", async () => {
    const { host, notify, openDoc } = setup();
    const created = await host.current!.port.create({
      intentId: "i",
      title: "Plan B",
      scopeKey: "ws",
    });
    host.current!.port.recoverCreated(created, "the text changed");
    expect(notify).toHaveBeenCalledTimes(1);
    const [message, action] = notify.mock.calls[0]!;
    expect(message).toContain("DOC-40");
    expect(message).toContain("the text changed");
    action.run();
    expect(openDoc).toHaveBeenCalledWith(created.docId);
  });

  it("refuses to create when the writer cannot write", async () => {
    const { host, notify, sent } = setup({ canWrite: false });
    await expect(host.current!.resolveGhostLink("Brand new")).resolves.toBeNull();
    expect(notify).toHaveBeenCalled();
    expect(sent).toHaveLength(0);
    await waitFor(() => expect(screen.queryByText("Create a new doc")).toBeNull());
  });
});
