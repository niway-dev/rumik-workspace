import { act, render, screen, waitFor } from "@testing-library/react";
import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { useConvexAuth, type ConvexReactClient } from "convex/react";
import { describe, expect, it, vi } from "vitest";
import { withIdentityRestore } from "./identity-restore";

const session = { session: { id: "s1" }, user: { id: "user-1" } };

function setup(getSession: () => Promise<unknown>) {
  let report: (authenticated: boolean) => void = () => {};
  const convex = {
    setAuth: vi.fn((_fetch: unknown, onChange: (authenticated: boolean) => void) => {
      report = onChange;
    }),
    clearAuth: vi.fn(),
  };
  const { client, restore } = withIdentityRestore({
    useSession: () => ({ data: session, isPending: false }),
    getSession,
    convex: { token: async () => ({ data: { token: "jwt" } }) },
  } as never);
  function Identity() {
    const { isAuthenticated, isLoading } = useConvexAuth();
    return <p data-testid="identity">{isLoading ? "loading" : String(isAuthenticated)}</p>;
  }
  // The real provider: what is tested is that it signs the socket again.
  render(
    <ConvexBetterAuthProvider client={convex as unknown as ConvexReactClient} authClient={client}>
      <Identity />
    </ConvexBetterAuthProvider>,
  );
  const answer = (authenticated: boolean) => act(async () => report(authenticated));
  const identity = () => screen.getByTestId("identity").textContent;
  return { convex, restore, answer, identity };
}

describe("withIdentityRestore", () => {
  it("signs the socket again when the session is still valid", async () => {
    const { convex, restore, answer, identity } = setup(async () => ({ data: session }));
    await answer(false);
    expect(identity()).toBe("false");
    expect(convex.setAuth).toHaveBeenCalledTimes(1);

    await act(() => restore());
    await waitFor(() => expect(convex.setAuth).toHaveBeenCalledTimes(2));
    await answer(true);
    expect(identity()).toBe("true");
  });

  it.each([
    ["the session is over", async () => ({ data: null })],
    ["the server does not answer", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("changes nothing when %s", async (_name, getSession) => {
    const { convex, restore, answer, identity } = setup(getSession);
    await answer(false);
    await act(() => restore());
    expect(convex.setAuth).toHaveBeenCalledTimes(1);
    expect(identity()).toBe("false");
  });

  it("asks for the session once when called twice at the same time", async () => {
    const getSession = vi.fn(async () => ({ data: null }));
    const { restore } = setup(getSession);
    await act(async () => {
      await Promise.all([restore(), restore()]);
    });
    expect(getSession).toHaveBeenCalledTimes(1);
  });
});
