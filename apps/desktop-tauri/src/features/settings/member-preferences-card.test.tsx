import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { MemberPreferencesCard } from "./member-preferences-card";

const state = vi.hoisted(() => ({
  github: { ready: true, login: "ada" as string | null },
}));

vi.mock("@rumik/sync-react", () => ({
  deviceTimeZone: () => "UTC",
  useAutoStartOnBranchCopy: () => [false, () => {}],
  useGitHubAccount: () => state.github,
  useMemberPrefs: () => ({
    ready: true,
    timezone: null,
    weekStartsOn: null,
    workspaceTimezone: "UTC",
    effectiveZone: "UTC",
    zoneNotice: null,
    setTimezone: () => {},
    setWeekStartsOn: () => {},
  }),
}));

describe("MemberPreferencesCard GitHub account", () => {
  beforeEach(() => {
    installFakeApi();
    state.github = { ready: true, login: "ada" };
  });

  it("shows the synced login and where to manage it on the web", () => {
    const url = "https://web.example/w/acme/preferences";
    renderWithProviders(<MemberPreferencesCard githubUrl={url} />);

    expect(screen.getByText("Connected as @ada")).toBeInTheDocument();
    expect(screen.getByText(url)).toBeInTheDocument();
  });

  it("says when no account is connected, and waits for the replica before saying so", () => {
    state.github = { ready: true, login: null };
    const { unmount } = renderWithProviders(<MemberPreferencesCard />);
    expect(screen.getByText("Not connected")).toBeInTheDocument();
    unmount();

    state.github = { ready: false, login: null };
    renderWithProviders(<MemberPreferencesCard />);
    expect(screen.queryByText("Not connected")).not.toBeInTheDocument();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });
});
