# Arquitectura por Capas y Herramientas Aceleradoras

> Mapa completo Frontend → Core SDK → Local/Sync → Convex Data Plane → Control Plane opcional, seleccionando herramientas que aceleran el MVP **sin romper ninguno de los 7 invariantes de [architecture.md](../architecture.md)**.

## Diagrama maestro por capas

```mermaid
flowchart TB
    subgraph SURFACES["1. Superficies de Usuario y Agentes (Thin Adapters)"]
        direction LR
        WEB["Web App<br/>React 19 + TanStack Start<br/>StyleX + Base UI (stylexui.dev)"]
        DESK["Desktop & Mobile<br/>Tauri v2 (Rust shell + SQLite)<br/>TanStack Start SPA mode (95% shared)"]
        MKT["Landing & Showcase<br/>StyleX (cards portados de ObsidianUI)"]
        CLI["CLI (ol)<br/>Bun + Commander/Clipanion<br/>--json · CI-safe · Device Flow"]
        MCP["MCP Server<br/>@modelcontextprotocol/sdk<br/>stdio / HTTP · draft-by-default"]
    end

    subgraph CORE["2. Core SDK Compartido (@open-linear/core · TypeScript puro)"]
        direction LR
        DOMAIN["Domain & Schemas<br/>Zod · UUIDv7 (logicalId)<br/>Commands & Validators"]
        DRAFTS["Drafts & Diff Engine<br/>Confluence Private Overlay<br/>Changeset Diff / Rebase"]
        SYNC["Tiered Sync Manager<br/>HOT board · WARM cache<br/>COLD Version-Hinted Docs"]
        STORE_IF["LocalStore Interface<br/>Outbox · Checkpoints · FTS"]
    end

    subgraph LOCAL["3. Persistencia Local por Plataforma"]
        direction LR
        WEB_DB["Web<br/>SQLite WASM (OPFS)<br/>o IndexedDB fallback"]
        NATIVE_DB["Desktop / Mobile / CLI<br/>Tauri SQLite (sqlx / Rust)<br/>bun:sqlite (CLI)"]
        DOC_CRDT["Rich Docs & Listas<br/>Tiptap / ProseMirror + Yjs<br/>(solo cuerpos COLD abiertos)"]
    end

    subgraph DATAPLANE["4. Data Plane — Convex (BYOC · Self-Hosted Docker · Managed)"]
        direction LR
        AUTH["Auth Local al Deployment<br/>@convex-dev/better-auth<br/>Google · GitHub · Okta/OIDC/SAML<br/>@better-auth/api-key · Device Flow"]
        API["Convex Functions (Autoridad)<br/>Queries (HOT feed + COLD doc)<br/>Mutations (idempotent opId + RBAC)<br/>Claim Leases · Atomic/Batch Publish"]
        DB["Convex Database & Files<br/>Tablas materializadas + headRev<br/>workspaceSeq + Operation Log<br/>Private Changesets + File Storage"]
    end

    subgraph OBS["5. Observabilidad & Control Plane Opcional (Comercial / ee)"]
        direction LR
        LOGS["Convex Log Streams<br/>function_execution JSON<br/>0 DB writes extra"]
        METER["Metering Aggregator<br/>Webhook / Axiom -> UsageBucket<br/>Reconciliación vs factura"]
        CP["Control Plane (Opcional)<br/>WorkspaceDeployment (routingEpoch)<br/>1-Click BYOC (Convex OAuth API)<br/>Billing · Migraciones Bridge"]
    end

    subgraph EXT["6. Integraciones Externas Opcionales (Cero acoplamiento)"]
        direction LR
        AR["Agent Runner"]
        WACH["Wachiman (Code Review)"]
        NK["Notekeeper (Memoria)"]
        GH["GitHub (PRs / Checks)"]
    end

    WEB --> DOMAIN
    DESK --> DOMAIN
    CLI --> DOMAIN
    MCP --> DOMAIN

    DOMAIN --> DRAFTS --> SYNC --> STORE_IF
    STORE_IF --> WEB_DB
    STORE_IF --> NATIVE_DB
    WEB --> DOC_CRDT
    DESK --> DOC_CRDT

    SYNC <-->|"HOT feed + COLD on-demand<br/>+ Outbox push"| API
    DOC_CRDT <-->|"Yjs delta al abrir doc"| API
    WEB & DESK & CLI & MCP -->|"Session / Device Flow / API Key"| AUTH
    AUTH --> API
    API --> DB

    API -.->|"Structured tag<br/>(sin PII)"| LOGS
    LOGS --> METER
    CP -.->|"Provisioning & routing<br/>(nunca en hot path)"| DATAPLANE

    EXT -.->|"CLI / MCP / Webhooks"| CLI
    EXT -.->|"CLI / MCP / Webhooks"| MCP
```

## Subdivisión de herramientas aceleradoras por capa

| Capa                                          | Herramienta recomendada                                                                                                                                                         | Por qué acelera sin sacrificar arquitectura                                                                                                                                                                                                                                                                       | Alternativa evaluada en Fase 0                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Monorepo & Runtime**                        | **Bun + Turborepo + TypeScript**                                                                                                                                                | Build veloz, `bun:sqlite` nativo para el CLI y tests rapidísimos.                                                                                                                                                                                                                                                 | pnpm + Turborepo                                                                                            |
| **Web & Routing**                             | **TanStack Start + React 19 + `@convex-dev/react-query`**                                                                                                                       | Un solo framework full-stack en Web que además compila en **SPA mode** para **Tauri v2** (Desktop/Mobile), logrando ~95% código compartido y UX 100% homogénea.                                                                                                                                                   | — (decisión confirmada por el usuario)                                                                      |
| **Core App UI & Styling**                     | **StyleX + Base UI (`@base-ui-components/react`) + `stylexui.dev` + TanStack Virtual**                                                                                          | Un solo sistema de estilos (StyleX, sin mezclar Tailwind); CSS atómico compile-time, type-safe para agentes IA. Los cards/efectos puntuales de ObsidianUI se portan directo a StyleX.                                                                                                                             | Tailwind v4 (descartado en app para evitar dos sistemas de estilos)                                         |
| **Desktop & Mobile**                          | **Tauri v2 (Rust + `tauri-plugin-sql` + Keychain)**                                                                                                                             | **1 solo frontend React + StyleX** + backend nativo en Rust + SQLite real + macOS/Win/Linux/iOS/Android; más liviano en RAM que Electron (Linear/Notion).                                                                                                                                                         | **GPUI / GPUIX** descartado para MVP (no soporta mobile ni CSS/DOM/Tiptap; duplicaría toda la UI y editor). |
| **Editor (Obsidian + Linear + Notion light)** | **Tiptap (ProseMirror) + Yjs**                                                                                                                                                  | Markdown fluido + bloques limpios (`/`, callouts, checklists, código, links `[[ID]]`, estilos custom) + merge offline sin pérdida. **Sin** bases de datos complejas tipo Notion en MVP.                                                                                                                           | BlockNote / Lexical                                                                                         |
| **Local Store & Sync**                        | **TanStack DB stack (`@tanstack/db` + `@tanstack/convex-db-collection` + `@tanstack/browser-db-sqlite-persistence` + `@tanstack/offline-transactions`) detrás de `LocalStore`** | Oficial de TanStack: SQLite OPFS en Web Worker, Web Locks para multi-tab, leader election y outbox idempotente; encaja 100% con TanStack Start. Drivers: Web = `wa-sqlite`/OPFS; Tauri v2 = Rust `tauri-plugin-sql` (`sqlx`); CLI/MCP = `bun:sqlite` (Reylo opcional solo para `.sql`/FTS5 puro en CLI/búsqueda). | `@trestleinc/replicate` (benchmark secundario en Step 0.2; no acoplar el core)                              |
| **Onboarding BYOC (estilo Threadbear)**       | **CLI `./setup` + Convex OAuth Platform APIs**                                                                                                                                  | Inspirado en `mikecann/threadbear`: el usuario forkea/corre setup, autentica su cuenta Convex y despliega su propia nube en minutos (o elige Niway Managed Cloud si no quiere cuenta Convex).                                                                                                                     | Self-hosted Docker Convex                                                                                   |
| **Backend & Realtime**                        | **Convex (Cloud + Self-Hosted Docker)**                                                                                                                                         | Evita construir desde cero sync, cron, file storage, reactive queries y OAuth BYOC (mucho más simple de configurar por usuarios que Cloudflare Durable Objects).                                                                                                                                                  | — (decisión firme)                                                                                          |
| **Auth & Identidad**                          | **`@convex-dev/better-auth` + `@better-auth/sso` + `@better-auth/api-key` + Device Flow**                                                                                       | Vive **dentro del deployment Convex** (cero BD central de Niway); soporta Google, GitHub, Okta, OIDC/SAML, tokens de agentes y CLI login.                                                                                                                                                                         | Convex OIDC/JWKS puro (fallback si falla algún plugin en self-hosted)                                       |
| **CLI & MCP**                                 | **Bun CLI + `@modelcontextprotocol/sdk`**                                                                                                                                       | Ambos importan `@open-linear/core`; contrato único validado por tests.                                                                                                                                                                                                                                            | —                                                                                                           |
| **Metering & Ops**                            | **Convex Log Streams → Webhook / Axiom**                                                                                                                                        | Atribución por `workspaceId` usando `database_io_read_bytes` y `execution_time_ms` reales con **0 escrituras extra en BD**.                                                                                                                                                                                       | Contadores en memoria/ventana solo como fallback en Free/Self-hosted                                        |
