import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  buildJoinLink,
  fetchDeploymentIdentity,
  parseJoinInput,
  resolveDisplayMode,
} from "@rumik/application/byoc";
import { WorkspaceJoinCard, type JoinFoundResult, type JoinLookupResult } from "@rumik/web-ui";

import { env } from "@/env/client";
import { PublicThemeFrame } from "@/components/auth/public-theme-frame";

const DOWNLOAD_URL = "https://github.com/niway-dev/rumik-workspace/releases";

type FoundConfig = {
  continueLabel?: string;
  continueHref?: string;
  secondaryLabel?: string;
  secondaryHref?: string;
  secondaryNewTab?: boolean;
  login?: boolean;
};

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

export function JoinPage() {
  const navigate = useNavigate();
  const [result, setResult] = useState<JoinLookupResult>({ status: "idle" });
  const [config, setConfig] = useState<FoundConfig>({});
  const requestSeq = useRef(0);
  const cloudOrigin = env.VITE_CONVEX_SITE_URL;

  useEffect(
    () => () => {
      // A Find still in flight finishes after leaving /auth/join and must not navigate.
      requestSeq.current += 1;
    },
    [],
  );

  const find = async (raw: string): Promise<void> => {
    const seq = ++requestSeq.current;
    setResult({ status: "probing" });
    let parsed: ReturnType<typeof parseJoinInput>;
    try {
      parsed = parseJoinInput(raw);
    } catch {
      setResult({ status: "not-found" });
      return;
    }
    const server = parsed.kind === "invite" ? parsed.link.server : parsed.server;
    const token = parsed.kind === "invite" ? parsed.link.token : null;
    const identityResult = await fetchDeploymentIdentity(server.origin);
    if (seq !== requestSeq.current) return;
    if (!identityResult.ok) {
      setResult({ status: "not-found" });
      return;
    }
    const { identity } = identityResult;
    const displayMode = resolveDisplayMode(
      identity,
      server.origin,
      cloudOrigin ? [cloudOrigin] : [],
    );
    if (parsed.kind === "invite" && displayMode === "cloud") {
      await navigate({
        to: "/invite/$token",
        params: { token: parsed.link.token },
        replace: true,
      });
      return;
    }
    const deepLink =
      token === null
        ? null
        : buildJoinLink({ serverOrigin: server.origin, token, scheme: "rumik" });
    const webUrl = identity.webUrl;
    const found: JoinFoundResult = {
      identity,
      deploymentOrigin: server.origin,
      displayMode,
      host: server.host,
      secondaryHost: webUrl === undefined || displayMode === "cloud" ? null : hostOf(webUrl),
    };
    if (displayMode === "cloud") {
      setConfig({ login: true });
    } else if (webUrl !== undefined) {
      const base = webUrl.replace(/\/+$/, "");
      setConfig({
        continueLabel: `Continue to ${identity.name} in browser`,
        continueHref: token === null ? base : `${base}/invite/${token}`,
      });
    } else if (deepLink !== null) {
      setConfig({
        continueLabel: "Open in Rumik Desktop",
        continueHref: deepLink,
        secondaryLabel: "Download Rumik",
        secondaryHref: DOWNLOAD_URL,
        secondaryNewTab: true,
      });
    } else {
      setConfig({
        continueLabel: "Download Rumik",
        continueHref: DOWNLOAD_URL,
      });
    }
    setResult({ status: "found", ...found });
  };

  return (
    <PublicThemeFrame>
      <WorkspaceJoinCard
        result={result}
        onFind={(raw) => void find(raw)}
        onContinue={() => {
          if (config.login === true) void navigate({ to: "/auth/login" });
        }}
        {...(config.continueLabel === undefined ? {} : { continueLabel: config.continueLabel })}
        {...(config.continueHref === undefined ? {} : { continueHref: config.continueHref })}
        {...(config.secondaryLabel === undefined ? {} : { secondaryLabel: config.secondaryLabel })}
        {...(config.secondaryHref === undefined ? {} : { secondaryHref: config.secondaryHref })}
        {...(config.secondaryNewTab === undefined
          ? {}
          : { secondaryNewTab: config.secondaryNewTab })}
        onBack={() => void navigate({ to: "/auth/login" })}
      />
    </PublicThemeFrame>
  );
}

export const Route = createFileRoute("/auth/join")({
  head: () => ({
    meta: [{ title: "Join a workspace — Rumik" }],
  }),
  component: JoinPage,
});
