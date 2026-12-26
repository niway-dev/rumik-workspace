import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { ROWS, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  // jsdom has no pointer capture; sonner asks for it when a toast is pressed.
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => localStorage.clear());

const USER_SCOPE = "user:m1";

const seedDocs = () =>
  seedStore({
    scopes: ["ws", "team:t1", "team:t2", USER_SCOPE],
    rows: [
      ...ROWS,
      row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" }),
      row("docs", "d2", "team:t1", {
        number: 2,
        title: "Engineering runbook",
        status: "published",
        ownerMemberId: "m1",
        tags: [],
      }),
    ],
  });

type World = { doc?: Record<string, unknown>; grants?: Record<string, unknown>[] };

/** Convex hands out one cached result per query: a fresh object on every read would loop a store. */
function liveOf(world: World = {}) {
  const getDoc = {
    id: "d2",
    key: "DOC-2",
    title: "Engineering runbook",
    status: "published",
    scopeKey: "team:t1",
    ownerMemberId: "m1",
    tags: [],
    access: "write",
    rev: 1,
    ...world.doc,
  };
  const body = {
    rev: 1,
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Welcome" }] }],
    },
  };
  const grants = world.grants ?? [];
  return (ref: unknown, args: unknown) => {
    const name = getFunctionName(ref as never);
    if (name === "docGrants:listDocGrants") return grants;
    if (name === getFunctionName(api.docs.getDoc)) {
      return (args as { docId: string }).docId === "d2" ? getDoc : undefined;
    }
    if (name === getFunctionName(api.bodies.getBody)) return body;
    return undefined;
  };
}

const openDoc = async (options: Parameters<typeof renderShell>[0] & { world?: World } = {}) => {
  const { world, ...rest } = options;
  const mutation = vi.fn<(...args: unknown[]) => Promise<unknown>>(
    rest.mutation ?? (async () => ({})),
  );
  const view = await renderShell({
    store: await seedDocs(),
    landing: { location: { kind: "docs", docId: "d2", tab: "editor" } },
    live: liveOf(world),
    ...rest,
    mutation,
  });
  return { view, mutation };
};

const called = (mutation: { mock: { calls: unknown[][] } }) =>
  mutation.mock.calls
    .map(([ref]) => getFunctionName(ref as never))
    .filter((name) => name === "docs:deleteDoc" || name === "docs:restoreDoc");

const openOptions = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: "Document options" }));
  return screen.findByRole("menuitem", { name: "Delete document" });
};

const TOAST = "“Engineering runbook” moved to Trash";
const LANDING = "Pick up where you left off";

describe("delete and Undo of a doc (desktop)", () => {
  it("deletes without asking, goes to the explorer, and Undo restores", async () => {
    const user = userEvent.setup();
    const { mutation } = await openDoc();

    await user.click(await openOptions(user));

    expect(await screen.findByText(TOAST)).toBeInTheDocument();
    expect(await screen.findByRole("list", { name: LANDING })).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(called(mutation)).toEqual(["docs:deleteDoc"]);

    await user.click(screen.getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(called(mutation)).toEqual(["docs:deleteDoc", "docs:restoreDoc"]));
  });

  it("offers the Trash from the toast", async () => {
    const user = userEvent.setup();
    await openDoc();
    await user.click(await openOptions(user));

    await user.click(await screen.findByRole("button", { name: "Open Trash" }));

    expect(await screen.findByRole("heading", { name: "Trash" })).toBeInTheDocument();
  });

  it("says that a failed Undo left the doc in Trash", async () => {
    const user = userEvent.setup();
    await openDoc({
      mutation: async (ref: unknown) => {
        if (getFunctionName(ref as never) === "docs:restoreDoc") {
          throw new ConvexError({ message: "Not allowed." });
        }
        return {};
      },
    });
    await user.click(await openOptions(user));

    await user.click(await screen.findByRole("button", { name: "Undo" }));

    expect(
      await screen.findByText(/Could not restore “Engineering runbook”:.*still in Trash\./),
    ).toBeInTheDocument();
  });

  it("asks first when other teams can read the doc", async () => {
    const user = userEvent.setup();
    const { mutation } = await openDoc({ world: { grants: [{ teamId: "t2" }] } });

    await user.click(await openOptions(user));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Restoring it does not bring the sharing back.");
    expect(called(mutation)).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "Move to Trash" }));

    expect(await screen.findByText(TOAST)).toBeInTheDocument();
    expect(called(mutation)).toEqual(["docs:deleteDoc"]);
  });

  it("cannot delete offline", async () => {
    const user = userEvent.setup();
    await openDoc({ status: { state: "offline" } });

    const item = await openOptions(user);

    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAccessibleDescription("Deleting a doc needs a connection.");
  });

  it("cannot delete a doc it may only read", async () => {
    const user = userEvent.setup();
    await openDoc({ world: { doc: { access: "read" } } });

    const item = await openOptions(user);

    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAccessibleDescription(
      "Only people with full access to this doc can delete it.",
    );
  });

  it("refuses while this device holds an offline draft of the doc", async () => {
    const user = userEvent.setup();
    const store = await seedDocs();
    const content = { type: "doc", content: [{ type: "paragraph" }] };
    await store.putOfflineDraft({
      docId: "d2",
      scopeKey: "team:t1",
      baseBodyRev: 1,
      baseContent: content,
      draftContent: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Typed offline" }] }],
      },
      updatedAt: 1,
    });
    // The reconnect merge cannot publish the draft, so it stays.
    const { mutation } = await openDoc({
      store,
      mutation: async () => {
        throw new ConvexError({ message: "Publish refused." });
      },
    });

    const item = await openOptions(user);

    await waitFor(() => expect(item).toHaveAttribute("aria-disabled", "true"));
    expect(item).toHaveAccessibleDescription(/offline/i);
    expect(called(mutation)).toEqual([]);
  });

  it("says a doc in Trash was moved there, and offers the Trash", async () => {
    const user = userEvent.setup();
    await openDoc({ world: { doc: { archivedAt: 1, deletedAt: 1 } } });

    expect(
      await screen.findByText(
        "This doc was moved to Trash. Someone who can edit it can restore it from Trash.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Doc body" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Document options" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open Trash" }));

    expect(await screen.findByRole("heading", { name: "Trash" })).toBeInTheDocument();
  });
});

describe("delete of a doc in Spanish (desktop)", () => {
  const openSpanish = async (options: Parameters<typeof openDoc>[0] = {}) => {
    const user = userEvent.setup();
    const opened = await openDoc({ locale: "es", ...options });
    return { ...opened, user };
  };
  const spanishOptions = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "Opciones del documento" }));
    return screen.findByRole("menuitem", { name: "Eliminar documento" });
  };

  it("names the action, the toast and a failed Undo in Spanish", async () => {
    const { user } = await openSpanish({
      mutation: async (ref: unknown) => {
        if (getFunctionName(ref as never) === "docs:restoreDoc") {
          throw new ConvexError({ message: "Not allowed." });
        }
        return {};
      },
    });
    const item = await spanishOptions(user);
    expect(item).toHaveTextContent("Eliminar");
    expect(item).toHaveAccessibleDescription("30 días en la papelera");

    await user.click(item);

    expect(
      await screen.findByText("“Engineering runbook” se movió a la papelera"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Abrir la papelera" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(
      await screen.findByText(
        /^No se pudo restaurar “Engineering runbook”:.*Sigue en la papelera\.$/,
      ),
    ).toBeInTheDocument();
  });

  it("says why it cannot delete offline", async () => {
    const { user } = await openSpanish({ status: { state: "offline" } });

    expect(await spanishOptions(user)).toHaveAccessibleDescription(
      "Eliminar un documento necesita conexión.",
    );
  });

  it("asks about a shared doc in Spanish", async () => {
    const { user } = await openSpanish({ world: { grants: [{ teamId: "t2" }] } });

    await user.click(await spanishOptions(user));

    const dialog = await screen.findByRole("alertdialog", {
      name: "¿Mover “Engineering runbook” a la papelera?",
    });
    expect(dialog).toHaveTextContent("Al restaurarlo no se recupera lo compartido.");
    expect(within(dialog).getByRole("button", { name: "Cancelar" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Mover a la papelera" })).toBeInTheDocument();
  });

  it("says where a trashed doc went", async () => {
    await openSpanish({ world: { doc: { archivedAt: 1, deletedAt: 1 } } });

    expect(
      await screen.findByText(
        "Este documento se movió a la papelera. Quien pueda editarlo puede restaurarlo desde allí.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Abrir la papelera" })).toBeInTheDocument();
  });
});
