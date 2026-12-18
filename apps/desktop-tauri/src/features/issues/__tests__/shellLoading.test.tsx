import { screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderShell, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => localStorage.clear());

describe("the first launch", () => {
  it("shows skeletons, never the empty message, until the workspace scope has its cursor", async () => {
    const store = await seedStore({ cursors: [] });
    const view = await renderShell({ store });

    expect(await screen.findByLabelText("Loading workspace")).toBeInTheDocument();
    expect(screen.queryByText("You are not in any team yet.")).not.toBeInTheDocument();

    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "ws", seq: 1 } });
    await view.refresh();

    await screen.findByRole("heading", { name: "Engineering" });
    expect(screen.queryByLabelText("Loading workspace")).not.toBeInTheDocument();
  });
});
