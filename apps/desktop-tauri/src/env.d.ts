/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The Convex deployment URL (`https://<name>.convex.cloud`). */
  readonly VITE_CONVEX_URL: string;
  /** The deployment's HTTP actions URL (`https://<name>.convex.site`), where Better Auth lives. */
  readonly VITE_CONVEX_SITE_URL: string;
  /** The web app, where an account is created. */
  readonly VITE_WEB_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
