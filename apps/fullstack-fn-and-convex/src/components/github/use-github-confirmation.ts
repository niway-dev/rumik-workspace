import { useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useEffect } from "react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { errorMessage } from "@/lib/convex-errors";
import { githubErrorMessage, type GitHubSearch } from "./github-search";

/**
 * Tokens and error codes already acted on. Module-level on purpose: a component that unmounts and
 * remounts while `confirmFlow` is in flight (the page swaps its tree when the workspace loads) would
 * lose a ref, and the second call would fail on the token the first one spent.
 */
const handledKeys = new Set<string>();

/**
 * The second step of every GitHub flow. GitHub's callback only parks a verified result and sends
 * the browser back with `?github_confirm=<token>`: nothing is saved until this signed-in member
 * calls `github:confirmFlow`, which refuses anyone but the member the flow was minted for. The
 * token is spent once per page load, so a render that runs twice (StrictMode, a re-mount) never confirms twice.
 * Either param is dropped from the address afterwards.
 */
export function useGitHubConfirmation(workspaceId: string, search: GitHubSearch): void {
  const confirmFlow = useMutation(api.github.confirmFlow);
  const navigate = useNavigate();
  const { github_confirm: token, github_error: errorCode } = search;

  useEffect(() => {
    const key = token ?? (errorCode === undefined ? null : `error:${errorCode}`);
    if (key === null || handledKeys.has(key)) return;
    handledKeys.add(key);
    const clear = () => void navigate({ to: ".", search: {}, replace: true });
    if (token === undefined) {
      toast.error(githubErrorMessage(errorCode ?? ""));
      clear();
      return;
    }
    confirmFlow({ workspaceId, state: token }).then(
      (result) => {
        toast.success(
          result.kind === "manifest"
            ? `GitHub App "${result.slug}" created. Install it on your organization next.`
            : result.kind === "install"
              ? `GitHub connected to ${result.accountLogin}.`
              : `GitHub account @${result.login} connected.`,
        );
        clear();
      },
      (error: unknown) => {
        toast.error(errorMessage(error));
        clear();
      },
    );
  }, [workspaceId, token, errorCode, confirmFlow, navigate]);
}
