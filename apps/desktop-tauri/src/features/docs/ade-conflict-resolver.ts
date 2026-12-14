import {
  buildResolverPrompt,
  type ConflictBlockInput,
  type ConflictResolver,
} from "@rumik/domain/docs";

/**
 * The `claude` resolver: builds the fenced prompt and hands it to the sandboxed runner of the Rust
 * core (`ade_run`: no shell, fixed argv, prompt on stdin, tools disabled, empty cwd, 30 s). The
 * answer is only text; `proposeResolution` validates it and nothing is applied from here.
 */
export function createClaudeResolver(run: (prompt: string) => Promise<string>): ConflictResolver {
  return {
    id: "claude",
    label: "Resolve with Claude",
    async resolve(input: ConflictBlockInput, options?: { signal?: AbortSignal }) {
      const output = await run(buildResolverPrompt(input));
      // The process cannot be recalled, but a stale answer is never shown: the caller aborted.
      if (options?.signal?.aborted) throw new Error("The request was cancelled.");
      return output;
    },
  };
}
