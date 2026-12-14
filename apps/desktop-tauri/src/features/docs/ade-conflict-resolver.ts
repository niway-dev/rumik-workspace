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
      let output: string;
      try {
        output = await run(buildResolverPrompt(input));
      } catch (error) {
        // Tauri rejects with the bare string the Rust core returned (timeout, output cap, exit).
        throw error instanceof Error ? error : new Error(String(error));
      }
      // The process cannot be recalled, but a stale answer is never shown: the caller aborted.
      if (options?.signal?.aborted) throw new Error("The request was cancelled.");
      return output;
    },
  };
}
