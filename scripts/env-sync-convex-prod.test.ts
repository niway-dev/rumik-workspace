import { describe, expect, it } from "bun:test";

import { buildProdEnvPlan, syncProd } from "./env-sync-convex-prod";
import type { RunResult, Runner } from "./infisical";

const BASE_ENV = {
  CONVEX_DEPLOY_KEY: "prod:deafening-kangaroo-399|secret-deploy-key",
  VITE_WEB_URL: "https://rumik.dev/",
  BETTER_AUTH_SECRET: "super-secret-auth-key",
};

describe("buildProdEnvPlan", () => {
  it("refuses to run without CONVEX_DEPLOY_KEY", () => {
    const res = buildProdEnvPlan({ VITE_WEB_URL: "https://rumik.dev" });
    expect("error" in res && res.error).toContain("CONVEX_DEPLOY_KEY");
  });

  it("uses VITE_WEB_URL as SITE_URL fallback, strips trailing slash, and builds Cloudflare + Google plan", () => {
    const res = buildProdEnvPlan({
      ...BASE_ENV,
      GOOGLE_CLIENT_ID: "gid",
      GOOGLE_CLIENT_SECRET: "gsec",
      EMAIL_PROVIDER: "cloudflare",
      CLOUDFLARE_ACCOUNT_ID: "cf-acct-1",
      CF_EMAIL_API_TOKEN: "cf-tok-secret",
      MAIL_FROM: "Rumik <no-reply@rumik.dev>",
      MAIL_REPLY_TO: "contacto@niway.dev",
    });
    expect("desired" in res).toBe(true);
    if (!("desired" in res)) return;
    expect(Object.fromEntries(res.desired)).toEqual({
      SITE_URL: "https://rumik.dev",
      BETTER_AUTH_SECRET: "super-secret-auth-key",
      GOOGLE_CLIENT_ID: "gid",
      GOOGLE_CLIENT_SECRET: "gsec",
      EMAIL_PROVIDER: "cloudflare",
      CF_ACCOUNT_ID: "cf-acct-1",
      CF_EMAIL_API_TOKEN: "cf-tok-secret",
      MAIL_FROM: "Rumik <no-reply@rumik.dev>",
      MAIL_REPLY_TO: "contacto@niway.dev",
    });
    expect(res.requireOnDeployment).toEqual([]);
  });

  it("supports Resend provider and prefers CF_ACCOUNT_ID over CLOUDFLARE_ACCOUNT_ID", () => {
    const cfOverride = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "cloudflare",
      CLOUDFLARE_ACCOUNT_ID: "default-acct",
      CF_ACCOUNT_ID: "override-acct",
      CF_EMAIL_API_TOKEN: "tok",
      MAIL_FROM: "no-reply@rumik.dev",
    });
    expect("desired" in cfOverride && cfOverride.desired.get("CF_ACCOUNT_ID")).toBe(
      "override-acct",
    );

    const resend = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_secret",
      MAIL_FROM: "Rumik <no-reply@rumik.dev>",
    });
    expect("desired" in resend).toBe(true);
    if (!("desired" in resend)) return;
    expect(Object.fromEntries(resend.desired)).toEqual({
      SITE_URL: "https://rumik.dev",
      BETTER_AUTH_SECRET: "super-secret-auth-key",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_secret",
      MAIL_FROM: "Rumik <no-reply@rumik.dev>",
    });
  });

  it("fails closed on half-configured Google OAuth or missing email credentials without leaking secrets", () => {
    const halfGoogle = buildProdEnvPlan({ ...BASE_ENV, GOOGLE_CLIENT_ID: "gid-only" });
    expect("error" in halfGoogle && halfGoogle.error).toContain("GOOGLE_CLIENT_SECRET");
    expect("error" in halfGoogle && halfGoogle.error).not.toContain("gid-only");

    const missingCfToken = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "cloudflare",
      CLOUDFLARE_ACCOUNT_ID: "acct-1",
      MAIL_FROM: "no-reply@rumik.dev",
    });
    expect("error" in missingCfToken && missingCfToken.error).toContain("CF_EMAIL_API_TOKEN");

    const missingResendKey = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "resend",
      MAIL_FROM: "no-reply@rumik.dev",
    });
    expect("error" in missingResendKey && missingResendKey.error).toContain("RESEND_API_KEY");

    const unknownProvider = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "postmark",
    });
    expect("error" in unknownProvider && unknownProvider.error).toContain(
      "none | cloudflare | resend",
    );
  });

  it("allows BETTER_AUTH_SECRET to remain on the deployment when not passed from GitHub", () => {
    const res = buildProdEnvPlan({
      CONVEX_DEPLOY_KEY: "prod:x|y",
      VITE_WEB_URL: "https://rumik.dev",
    });
    expect("requireOnDeployment" in res && res.requireOnDeployment).toEqual(["BETTER_AUTH_SECRET"]);
  });
});

describe("syncProd", () => {
  it("sets changed values through stdin, skips unchanged values, and never logs secret values", () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const remote = new Map<string, string>([
      ["SITE_URL", "https://rumik.dev"],
      ["BETTER_AUTH_SECRET", "old-secret"],
    ]);
    const convex: Runner = (args, options): RunResult => {
      calls.push({ args, stdin: options?.stdin });
      if (args[0] === "env" && args[1] === "get") {
        const val = remote.get(args[2]!);
        return val !== undefined
          ? { exitCode: 0, stdout: `${val}\n`, stderr: "" }
          : { exitCode: 1, stdout: "", stderr: "not found" };
      }
      if (args[0] === "env" && args[1] === "set") {
        remote.set(args[2]!, options?.stdin ?? "");
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected" };
    };

    const logs: string[] = [];
    const code = syncProd({
      convex,
      processEnv: {
        ...BASE_ENV,
        EMAIL_PROVIDER: "cloudflare",
        CLOUDFLARE_ACCOUNT_ID: "acct-1",
        CF_EMAIL_API_TOKEN: "cf-very-secret-token",
        MAIL_FROM: "Rumik <no-reply@rumik.dev>",
      },
      log: (line) => logs.push(line),
    });

    expect(code).toBe(0);
    expect(remote.get("BETTER_AUTH_SECRET")).toBe("super-secret-auth-key");
    expect(remote.get("CF_EMAIL_API_TOKEN")).toBe("cf-very-secret-token");
    expect(calls.find((c) => c.args[1] === "set" && c.args[2] === "SITE_URL")).toBeUndefined();
    expect(calls.find((c) => c.args[1] === "set" && c.args[2] === "CF_EMAIL_API_TOKEN")).toEqual({
      args: ["env", "set", "CF_EMAIL_API_TOKEN"],
      stdin: "cf-very-secret-token",
    });
    const combinedLogs = logs.join("\n");
    expect(combinedLogs).not.toContain("cf-very-secret-token");
    expect(combinedLogs).not.toContain("super-secret-auth-key");
  });

  it("fails if BETTER_AUTH_SECRET is omitted in CI and absent on the Convex deployment", () => {
    const convex: Runner = (): RunResult => ({ exitCode: 1, stdout: "", stderr: "not found" });
    const logs: string[] = [];
    const code = syncProd({
      convex,
      processEnv: {
        CONVEX_DEPLOY_KEY: "prod:x|y",
        VITE_WEB_URL: "https://rumik.dev",
      },
      log: (line) => logs.push(line),
    });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("BETTER_AUTH_SECRET");
  });
});
