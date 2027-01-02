import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import type { ComponentType, ReactNode } from "react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPFS_REPLICAS_ROOT, retiredKeyOf, userHashOf } from "@rumik/infra-sync/web-sqlite";

const DEPLOYMENT = "https://example.convex.cloud";

const auth = vi.hoisted(() => ({ getSession: vi.fn(), signOut: vi.fn() }));
const toastError = vi.hoisted(() => vi.fn());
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
  OnboardingFlow: function FakeFlow({ onSignOut }: { onSignOut: () => Promise<unknown> }) {
    const [busy, setBusy] = useState(false);
    return (
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void onSignOut().then(
            (signedOut) => signedOut === false && setBusy(false),
            () => {
              toastError("failed");
              setBusy(false);
            },
          );
        }}
      >
        Sign out
      </button>
    );
  },
}));
vi.mock("sonner", () => ({ toast: { error: toastError } }));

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

const confirm = vi.fn<(message?: string) => boolean>();
const warn = vi.fn();

beforeEach(async () => {
  events = [];
  memberFolders = new Set(["ws-one"]);
  userHash = await userHashOf(DEPLOYMENT, "user-ada");
  window.localStorage.clear();
  stubOpfs();
  toastError.mockReset();
  warn.mockReset();
  confirm.mockReset();
  confirm.mockImplementation(() => {
    events.push("ask");
    return true;
  });
  vi.spyOn(window, "confirm").mockImplementation(confirm);
  vi.spyOn(console, "warn").mockImplementation(warn);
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const screens = [
  { name: "the workspace redirect error screen", node: <WorkspaceRedirect />, button: "Sign out" },
  { name: "onboarding", node: <OnboardingPage />, button: "Sign out" },
  { name: "the invite page", node: <InvitePage />, button: "Sign out and switch account" },
];

describe.each(screens)("signing out from $name", ({ node, button }) => {
  const clickSignOut = async (onceShown = () => {}) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
    const signOutButton = await screen.findByRole("button", { name: button });
    onceShown();
    await userEvent.setup().click(signOutButton);
  };
  const expectCopyKept = () => {
    expect(memberFolders.size).toBe(1);
    expect(window.localStorage.getItem(retiredKeyOf(userHash))).toBeNull();
  };

  it("asks first, then erases the local copy after the server ended the session", async () => {
    await clickSignOut();

    await waitFor(() => expect(events).toEqual(["ask", "server", "erase"]));
    expect(confirm).toHaveBeenCalledWith(
      "Changes and drafts that have not synced may be only on this device. They will be lost. Sign out anyway?",
    );
    expect(memberFolders.size).toBe(0);
    expect(window.localStorage.getItem(retiredKeyOf(userHash))).not.toBeNull();
  });

  it("stays signed in and erases nothing when the member cancels", async () => {
    confirm.mockReturnValue(false);

    await clickSignOut();

    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: button })).toBeEnabled());
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expectCopyKept();
  });

  it("does not ask when this browser holds no copy", async () => {
    memberFolders.clear();

    await clickSignOut();

    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("erases nothing when the server reports no session", async () => {
    await clickSignOut(() => auth.getSession.mockResolvedValue({ data: null, error: null }));

    await waitFor(() => expect(events).toEqual(["server"]));
    await settle();
    expect(confirm).not.toHaveBeenCalled();
    expectCopyKept();
  });

  it("signs out without erasing, and warns, when the session cannot be read", async () => {
    const unreadable = { data: null, error: { message: "Too many requests" } };

    await clickSignOut(() => auth.getSession.mockResolvedValue(unreadable));

    await waitFor(() => expect(events).toEqual(["server"]));
    await settle();
    expect(warn).toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expectCopyKept();
  });

  it("keeps the local copy when the server sign-out fails", async () => {
    auth.signOut.mockResolvedValue({ data: null, error: { message: "Session error" } });

    await clickSignOut();

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    await settle();
    expect(events).toEqual(["ask"]);
    expectCopyKept();
  });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
