import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import type { ConvexReactClient } from "convex/react";
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/app/app";
import { I18nRoot } from "@/app/i18n-root";
import { SettingsProvider } from "@/app/settings-context";
import { installFakeApi } from "@/test/fake-api";
import {
  createAuthSessionStore,
  createMemoryAuthSessionPersistence,
} from "@/lib/auth-session-store";
import type { ServerAuthClient } from "@/lib/auth-client";
import { createPendingOAuthStore } from "@/lib/deep-link";
import { createServerProfile } from "@/lib/server-profile";
import { createServerRegistry } from "@/lib/server-registry";
import { createServerRuntimeManager } from "@/lib/server-runtime";
import { ServerSessionProvider } from "../server-session-provider";
import { useServers } from "../servers-context";
import type { DeepLinkSource } from "../use-deep-links";

const TOKEN = "A".repeat(43);
const CLOUD_ORIGIN = import.meta.env.VITE_CONVEX_SITE_URL as string;

const shell = vi.hoisted(() => ({ mounts: 0, unmounts: 0, typed: "" }));

vi.mock("@/features/account/account-gate", () => ({
  AccountGate: () => {
    const [text, setText] = useState(shell.typed);
    const servers = useServers();
    useEffect(() => {
      shell.mounts += 1;
      return () => {
        shell.unmounts += 1;
      };
    }, []);
    return (
      <div data-testid="shell">
        <button data-workspace-switcher-trigger="">Workspace</button>
        <button onClick={() => servers?.openJoin()}>Add a workspace</button>
        <label>
          Editor text
          <textarea
            aria-label="Editor text"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              shell.typed = event.target.value;
            }}
          />
        </label>
      </div>
    );
  },
}));
vi.mock("@/features/settings/settings-page", () => ({ SettingsPage: () => <p>settings area</p> }));
vi.mock("@/features/issues/desktop-shell", () => ({ DesktopShell: () => <p>shell content</p> }));
vi.mock("@/features/tabs/desktop-tabs-provider", () => ({
  DesktopTabsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/use-online", () => ({ useOnline: () => true }));

function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
  };
}

function fakeDeepLinks() {
  let handler: ((url: string) => void) | null = null;
  const source: DeepLinkSource = {
    listen: async (next) => {
      handler = next;
      return () => {
        handler = null;
      };
    },
    takePending: async () => [],
  };
  return { source, emit: (url: string) => act(() => handler?.(url)) };
}

const identity = {
  name: "Happy Otter",
  logoUrl: null,
  mode: "self-hosted",
  authMethods: ["password", "google"],
  signup: "invite-only",
};

const preview = {
  workspaceName: "Rumik Core",
  role: "member",
  invitedByName: "Cristian",
  emailHint: "a***@example.com",
  expired: false,
  teamNames: ["Engineering"],
};

async function setup() {
  installFakeApi();
  localStorage.clear();
  shell.mounts = 0;
  shell.unmounts = 0;
  shell.typed = "";
  const cloud = createServerProfile({
    id: "default",
    label: "Rumik Cloud",
    kind: "trial",
    mode: "cloud",
    convexUrl: "https://placeholder.convex.cloud",
    convexSiteUrl: CLOUD_ORIGIN,
    logoUrl: null,
    authMethods: ["password"],
    signup: "open",
    identityFetchedAt: Date.now(),
  });
  const storage = memoryStorage();
  const registry = createServerRegistry({ storage, defaultProfile: null });
  registry.add(cloud);
  const persistence = createMemoryAuthSessionPersistence();
  const seeded = createAuthSessionStore("default", { persistence });
  await seeded.hydrate();
  seeded.allowWrites();
  await seeded.storage.setItem(
    `${seeded.storagePrefix}_cookie`,
    JSON.stringify({ "better-auth.session_token": { value: "tok", expires: null } }),
  );
  await seeded.flush();
  const manager = createServerRuntimeManager({
    registry,
    persistence,
    createConvexClient: () => ({ close: async () => {} }) as unknown as ConvexReactClient,
    wipeReplica: async () => {},
    createAuth: (profile) => {
      const sessionStore = createAuthSessionStore(profile.id, { persistence });
      return {
        profileId: profile.id,
        convexSiteUrl: profile.convexSiteUrl,
        storagePrefix: sessionStore.storagePrefix,
        sessionStore,
        authClient: {
          useSession: () => ({ data: null, isPending: false }),
          signIn: {
            email: async () => ({ data: {}, error: null }),
            social: async () => ({ data: { url: "https://accounts.google.com/x" }, error: null }),
          },
          signUp: { email: async () => ({ data: {}, error: null }) },
          signOut: async () => ({}),
          updateSession: vi.fn(),
        },
        hydrate: () => sessionStore.hydrate(),
        allowWrites: () => sessionStore.allowWrites(),
        clearSession: () => sessionStore.clear(),
      } as unknown as ServerAuthClient;
    },
  });
  const links = fakeDeepLinks();
  const fetchImpl = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/.well-known/rumik.json")) {
      return new Response(JSON.stringify(identity), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", { status: 404 });
  });
  const previewInvitation = vi.fn(async () => preview);
  const view = render(
    <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
      <I18nRoot>
        <ServerSessionProvider
          registry={registry}
          manager={manager}
          pending={createPendingOAuthStore()}
          deepLinkSource={links.source}
          fetchImpl={fetchImpl as unknown as typeof fetch}
          previewInvitation={previewInvitation}
          readUnsyncedCount={async () => 0}
          trustedCloudOrigin={CLOUD_ORIGIN}
        >
          {(runtime) => (
            <App
              serverProfile={runtime.profile}
              authClient={runtime.auth.authClient as never}
              convexClient={runtime.convexClient}
              sessionStore={runtime.auth.sessionStore}
              onClearSession={runtime.auth.clearSession}
            />
          )}
        </ServerSessionProvider>
      </I18nRoot>
    </SettingsProvider>,
  );
  await screen.findByTestId("shell");
  return { view, registry, storage, persistence, links };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("join links over a signed-in shell", () => {
  it("shows Invite over the shell, keeps its editor text, and Back returns to it", async () => {
    const { links } = await setup();
    const user = userEvent.setup();
    const editor = screen.getByLabelText("Editor text");
    await user.type(editor, "unsaved draft");
    expect(editor).toHaveValue("unsaved draft");

    await links.emit(`rumik://join#happy-otter-123/${TOKEN}`);
    expect(
      await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Editor text")).toHaveValue("unsaved draft");
    const shellLayer = screen.getByTestId("shell").parentElement;
    expect(shellLayer).toHaveAttribute("inert");
    expect(shellLayer).toHaveAttribute("aria-hidden", "true");

    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.queryByRole("heading", { name: "Join Rumik Core on Rumik" }),
    ).not.toBeInTheDocument();
    const sameEditor = screen.getByLabelText("Editor text");
    expect(sameEditor).toBe(editor);
    expect(sameEditor).toHaveValue("unsaved draft");
  });

  it("keeps the keyboard contract: Escape is Back, and focus returns to the editor", async () => {
    const { links, registry } = await setup();
    // Not `modal`: the shell below is `inert`, which jsdom's Tab does not honor.
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/app/app.tsx",
      trigger: () => screen.getByLabelText("Editor text"),
      open: () => links.emit(`rumik://join#happy-otter-123/${TOKEN}`),
      overlay: () => document.querySelector<HTMLElement>("[data-pre-session-overlay]"),
    });
    expect(registry.getSnapshot().profiles).toHaveLength(1);
  });

  it("returns focus to the workspace switcher when the menu item that opened it is gone", async () => {
    const { links } = await setup();
    const item = document.body.appendChild(document.createElement("button"));
    item.focus();
    await links.emit(`rumik://join#happy-otter-123/${TOKEN}`);
    item.remove();
    await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" });
    const overlay = document.querySelector("[data-pre-session-overlay]");
    await waitFor(() => expect(overlay).toContainElement(document.activeElement as HTMLElement));
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "Workspace" })).toHaveFocus());
  });

  it("closes an invite with Escape after it replaced a join card with text in it", async () => {
    const { links } = await setup();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add a workspace" }));
    const overlay = () => document.querySelector<HTMLElement>("[data-pre-session-overlay]");
    await waitFor(() => expect(overlay()).not.toBeNull());
    await user.type(within(overlay()!).getByRole("textbox"), "acme");
    await user.keyboard("{Escape}");
    expect(overlay()).not.toBeNull();

    await links.emit(`rumik://join#happy-otter-123/${TOKEN}`);
    await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(overlay()).toBeNull());
  });

  it("does not remount the shell and writes no identity, registry or keychain data", async () => {
    const { links, registry, storage, persistence } = await setup();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Editor text"), "keep me");
    const registryBefore = storage.getItem("rumik.servers.v1");
    const keychainBefore = JSON.stringify([...persistence.entries]);
    const localBefore = JSON.stringify(Object.entries(localStorage));

    await links.emit(`rumik://join#happy-otter-123/${TOKEN}`);
    await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" });
    expect(shell.mounts).toBe(1);
    expect(storage.getItem("rumik.servers.v1")).toBe(registryBefore);
    expect(JSON.stringify([...persistence.entries])).toBe(keychainBefore);
    expect(JSON.stringify(Object.entries(localStorage))).toBe(localBefore);

    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Join Rumik Core on Rumik" }),
      ).not.toBeInTheDocument(),
    );
    expect(shell.mounts).toBe(1);
    expect(shell.unmounts).toBe(0);
    expect(screen.getByLabelText("Editor text")).toHaveValue("keep me");
    expect(registry.getSnapshot().activeServerId).toBe("default");
    expect(storage.getItem("rumik.servers.v1")).toBe(registryBefore);
    expect(JSON.stringify([...persistence.entries])).toBe(keychainBefore);
    expect(JSON.stringify(Object.entries(localStorage))).toBe(localBefore);
  });
});
