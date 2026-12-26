import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const confirm = vi.hoisted(() => vi.fn());
const navigate = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("convex/react", () => ({ useMutation: () => confirm }));

import { useGitHubConfirmation } from "../use-github-confirmation";
import { githubErrorMessage, returnPathOf, validateGitHubSearch } from "../github-search";

beforeEach(() => {
  confirm.mockResolvedValue({ kind: "install", installationId: "9", accountLogin: "acme" });
});
afterEach(() => vi.clearAllMocks());

describe("useGitHubConfirmation (AC15)", () => {
  it("does nothing without a confirmation or an error in the address", () => {
    renderHook(() => useGitHubConfirmation("w1", {}));
    expect(confirm).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("confirms the token once, reports it and clears the address", async () => {
    const { rerender } = renderHook(() => useGitHubConfirmation("w1", { github_confirm: "tok" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("GitHub connected to acme."));
    rerender();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith({ workspaceId: "w1", state: "tok" });
    expect(navigate).toHaveBeenCalledWith({ to: ".", search: {}, replace: true });
  });

  it("does not confirm again when the component remounts while the address still has the token", async () => {
    const first = renderHook(() => useGitHubConfirmation("w1", { github_confirm: "tok-remount" }));
    first.unmount();
    renderHook(() => useGitHubConfirmation("w1", { github_confirm: "tok-remount" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("says which account or App each kind connected", async () => {
    confirm.mockResolvedValueOnce({ kind: "user_oauth", login: "octocat" });
    renderHook(() => useGitHubConfirmation("w1", { github_confirm: "a" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("GitHub account @octocat connected."),
    );
    confirm.mockResolvedValueOnce({ kind: "manifest", slug: "rumik" });
    renderHook(() => useGitHubConfirmation("w1", { github_confirm: "b" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringContaining('GitHub App "rumik" created'),
      ),
    );
  });

  it("toasts a refused confirmation (another user, an expired token) and still clears the address", async () => {
    confirm.mockRejectedValueOnce(new Error("forbidden"));
    renderHook(() => useGitHubConfirmation("w1", { github_confirm: "tok-refused" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(navigate).toHaveBeenCalledWith({ to: ".", search: {}, replace: true });
  });

  it("shows GitHub's own error code as plain copy without calling the server", async () => {
    renderHook(() => useGitHubConfirmation("w1", { github_error: "installation_not_accessible" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Your GitHub account cannot access that installation.",
      ),
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalled();
  });
});

describe("github search helpers", () => {
  it("keeps only the two known string params", () => {
    expect(validateGitHubSearch({ github_confirm: "x", github_error: "", other: 1 })).toEqual({
      github_confirm: "x",
    });
    expect(validateGitHubSearch({ github_confirm: 5 })).toEqual({});
  });
  it("never echoes an unknown error code", () => {
    expect(githubErrorMessage("<script>")).toBe(
      "GitHub could not complete that step. Start again.",
    );
  });
  it("builds a /w/ return path", () => {
    expect(returnPathOf("acme", "preferences")).toBe("/w/acme/preferences");
    expect(returnPathOf("acme", "settings/accounts")).toBe("/w/acme/settings/accounts");
  });
});
