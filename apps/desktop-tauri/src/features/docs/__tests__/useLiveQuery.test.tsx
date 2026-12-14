import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useLiveQuery } from "../use-live-query";

const subscriptions = { added: 0, removed: 0 };
let result: unknown = undefined;
let notify: (() => void) | null = null;

vi.mock("@/features/sync/desktop-sync-provider", () => ({
  useConvexClient: () => client,
}));

const client = {
  watchQuery: () => ({
    onUpdate: (callback: () => void) => {
      subscriptions.added += 1;
      notify = callback;
      return () => {
        subscriptions.removed += 1;
      };
    },
    localQueryResult: () => result,
  }),
};

function Probe() {
  const [count, setCount] = useState(0);
  // The args object is new on every render: only its content may decide the subscription.
  const value = useLiveQuery(api.docs.getDoc, { workspaceId: "w", docId: "d1" });
  return (
    <button type="button" onClick={() => setCount(count + 1)}>
      {String(value)}:{count}
    </button>
  );
}

describe("useLiveQuery", () => {
  it("subscribes once however often the screen renders, and follows the client's updates", async () => {
    render(<Probe />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button"));
    await user.click(screen.getByRole("button"));
    expect(subscriptions).toEqual({ added: 1, removed: 0 });

    result = "ready";
    act(() => notify?.());
    expect(screen.getByRole("button")).toHaveTextContent("ready:2");
    expect(subscriptions).toEqual({ added: 1, removed: 0 });
  });
});
