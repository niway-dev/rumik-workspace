import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPFS_REPLICAS_ROOT, retiredKeyOf, userHashOf } from "@rumik/infra-sync/web-sqlite";

const DEPLOYMENT = "https://example.convex.cloud";

const auth = vi.hoisted(() => ({ getSession: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/auth/auth-client", () => ({ authClient: auth }));
vi.mock("@/env/client", () => ({
  env: {
    VITE_CONVEX_URL: "https://example.convex.cloud",
    VITE_CONVEX_SITE_URL: "https://rumik-cloud.convex.site",
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    ...options,
    useParams: () => ({ token: "tok-123" }),
    useSearch: () => ({}),
  }),
  redirect: vi.fn(),
  Navigate: () => null,
  Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
  useRouter: () => ({ invalidate: async () => {} }),
}));
vi.mock("@convex-dev/react-query", () => ({
  convexQuery: (fn: unknown) => ({
    queryKey: [getFunctionName(fn as never)],
    queryFn: async () => {
      throw new Error("unavailable");
    },
  }),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = async () => ({
      workspaceName: "Acme",
      role: "member",
      invitedByName: "Ada",
      emailHint: "b***@acme.com",
      expired: false,
      teamNames: [],
    });
  },
}));
vi.mock("convex/react", () => ({ useMutation: () => vi.fn() }));
vi.mock("@/components/onboarding/onboarding-flow", () => ({
  OnboardingFlow: ({ onSignOut }: { onSignOut: () => Promise<unknown> }) => (
    <button type="button" onClick={() => void onSignOut().catch(() => {})}>
      Sign out
    </button>
  ),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

import { Route as OnboardingRoute } from "../../routes/_authenticated/onboarding";
import { WorkspaceRedirect } from "../../routes/index";
import { InvitePage } from "../../routes/invite/$token";

const OnboardingPage = (OnboardingRoute as unknown as { component: ComponentType }).component;

let events: string[] = [];
let memberFolders: Set<string>;
let userHash: string;

function stubOpfs() {
  const notFound = () => Object.assign(new Error("not found"), { name: "NotFoundError" });
  const user = {
    keys: async function* () {
      yield* Array.from(memberFolders);
    },
    removeEntry: async (name: string) => {
      events.push("erase");
      memberFolders.delete(name);
    },
  };
  const replicas = {
    getDirectoryHandle: async (name: string) => {
      if (name !== userHash) throw notFound();
      return user;
    },
    removeEntry: async () => {},
  };
  const root = {
    getDirectoryHandle: async (name: string) => {
      if (name !== OPFS_REPLICAS_ROOT) throw notFound();
      return replicas;
    },
  };
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { getDirectory: async () => root },
  });
}

beforeEach(async () => {
  events = [];
  memberFolders = new Set(["ws-one"]);
  userHash = await userHashOf(DEPLOYMENT, "user-ada");
  window.localStorage.clear();
  stubOpfs();
  auth.getSession.mockReset();
  auth.getSession.mockResolvedValue({
    data: { user: { id: "user-ada", email: "ada@example.com" } },
    error: null,
  });
  auth.signOut.mockReset();
  auth.signOut.mockImplementation(async () => {
    events.push("server");
    return { data: { success: true }, error: null };
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 404 })),
  );
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "storage");
  vi.unstubAllGlobals();
});

const screens = [
  { name: "the workspace redirect error screen", node: <WorkspaceRedirect />, button: "Sign out" },
  { name: "onboarding", node: <OnboardingPage />, button: "Sign out" },
  { name: "the invite page", node: <InvitePage />, button: "Sign out and switch account" },
];

describe.each(screens)("signing out from $name", ({ node, button }) => {
  const clickSignOut = async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
    await userEvent.setup().click(await screen.findByRole("button", { name: button }));
  };

  it("erases the member's local copy after the server ended the session", async () => {
    await clickSignOut();

    await waitFor(() => expect(events).toEqual(["server", "erase"]));
    expect(memberFolders.size).toBe(0);
    expect(window.localStorage.getItem(retiredKeyOf(userHash))).not.toBeNull();
  });

  it("keeps the local copy when the server sign-out fails", async () => {
    auth.signOut.mockResolvedValue({ data: null, error: { message: "Session error" } });

    await clickSignOut();

    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1));
    expect(events).toEqual([]);
    expect(memberFolders.size).toBe(1);
    expect(window.localStorage.getItem(retiredKeyOf(userHash))).toBeNull();
  });
});
