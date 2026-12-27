// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

/** The deployment's environment variables. Every GitHub function reads them through here, so a test stubs one place. */
export function deploymentEnv(): Record<string, string | undefined> {
  return process.env;
}

/** Rumik Cloud runs one official GitHub App, set by its operators: nobody creates an App from the app. */
export function isCloudInstance(): boolean {
  return deploymentEnv().RUMIK_INSTANCE_MODE === "cloud";
}
