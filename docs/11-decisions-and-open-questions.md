# Registro de decisiones y preguntas abiertas

> Actualizado: 2026-12-08 (tras investigación web inicial y borrador al 90% de ADRs 0001–0007 para revalidación con Fable).

## Dirección definida por el usuario

- Open source; núcleo 100% independiente de Niway (sin BD central obligatoria).
- Convex como backend inicial; onboarding BYOC sencillo, self-hosted real, cloud opcional y administración de instancias.
- Evitar pricing por seats (usuarios y agentes ilimitados; cobro por consumo / servicios).
- Local-first por UX instantánea, control de costos y versionado; web/desktop/mobile.
- **Drafts estilo Confluence:** los borradores/changesets existen de forma privada en el workspace propio (accesibles entre dispositivos y agentes del dueño) y se vuelven visibles/compartibles para el equipo al hacer `Publish`.
- **Suscripciones acotadas (Tiered Sync):** tablero activo en tiempo real, pero **sin suscribirse permanentemente** a documentos técnicos cerrados ni canales masivos inactivos.
- **Auth descentralizada:** Better Auth (`@convex-dev/better-auth`) dentro de cada deployment Convex con proveedores externos (Google, GitHub, Okta, OIDC/SAML), sin depender del proveedor/BD central de Niway.
- Agentes nativos: CLI + MCP sobre SDK compartido, skills/playbooks; R2 para evaluar después.
- Querer tener algo funcionando desde el inicio por fases, con cada decisión en su documento propio listo al 90% para revalidación final con Fable.

## Propuestas arquitectónicas al 90% (ADRs en `docs/adr/`, pendientes de aprobación final)

- [ADR-0001](adr/0001-logical-ids-and-operation-model.md): UUIDv7 `logicalId` + `workspaceSeq` + `headRev` + operation log + tombstones.
- [ADR-0002](adr/0002-tiered-local-first-sync-over-convex.md): Suscripciones en 3 niveles (HOT / WARM / COLD con Version-Hinted SWR) + Yjs acotado solo a cuerpos de documentos colaborativos.
- [ADR-0003](adr/0003-confluence-style-private-drafts-and-changesets.md): Changesets privados en servidor (`ownerId` + delegación de agentes) con diff overlay y `Publish` atómico/por lotes.
- [ADR-0004](adr/0004-shared-core-sdk-cli-mcp-and-playbooks.md): `@rumik/core` compartido + CLI primero + MCP + Claim Leases + skills/playbooks como datos no confiables.
- [ADR-0005](adr/0005-decentralized-auth-better-auth-and-byoc.md): `@convex-dev/better-auth` local al deployment + `@better-auth/sso` (Okta/OIDC/SAML) + `@better-auth/api-key` + CLI Device Flow + Convex OAuth Platform APIs para BYOC.
- [ADR-0006](adr/0006-zero-write-amplification-metering-and-tenancy.md): Metering con cero write amplification vía Convex Log Streams (`function_execution` metrics) + Bridge Model + migración por `routingEpoch`.
- [ADR-0007](adr/0007-open-source-license-and-commercial-boundary.md): Recomendación Apache-2.0 Core + Control Plane comercial (con alternativa híbrida AGPL-3.0 + Apache-2.0 SDK documentada).

## Hallazgos verificados en investigación inicial (2026-12-08)

- **Convex Pricing & Tiers:** Free/Starter ($0 base, S16, 1M calls, 0.5 GB DB, 1 GB I/O; Starter permite pay-as-you-go), Professional ($25/dev/mes, S256, 25M calls + ~$2/M extra, 50 GB DB, 50 GB I/O + ~$0.20/GB, log streams y backups diarios), Enterprise (desde $2,500/mes). _Confirmar términos exactos y cuotas por cuenta/deployment en Step 0.5 antes de publicar precios._
- **Convex Platform APIs & Self-hosted:** Existen OAuth 2.0 Apps con team-scoped y deployment-scoped tokens + Management API para provisioning BYOC. El backend open source de Convex usa licencia **FSL Apache 2.0**, corre vía Docker con SQLite por defecto o PostgreSQL/MySQL + S3 en producción.
- **Convex Log Streams:** Emiten eventos JSON `function_execution` con `database_io_read_bytes`, `database_io_write_bytes`, `execution_time_ms`, `action_memory_used_mb`, file reads y network egress hacia Axiom, Datadog, PostHog o custom webhook (disponible en Pro+). Resuelve el dilema de metering sin escrituras extra en BD.
- **Local-first sobre Convex:** Existen `@trestleinc/replicate` (Apache-2.0, SQLite OPFS/`op-sqlite` + Yjs CRDT + tablas materializadas en Convex), `convex-localfirst`, y `@tanstack/convex-db-collection` (TanStack DB). Quedan en benchmark comparativo en Step 0.2 frente a oplog/outbox ligero + Yjs solo en docs.
- **Better Auth + Convex:** `@convex-dev/better-auth` es componente oficial; soporta Google/GitHub, `@better-auth/sso` (Okta, OIDC, SAML 2.0), `@better-auth/api-key` y OAuth 2.0 Device Flow. Queda validar compatibilidad completa en Convex self-hosted Docker (Step 0.1).
- **Competencia verificada (`itsaplan.dev` / `PerpetualSoftware/pad`):** Ya existe un competidor AI-native open source con MCP, agentes asignables y CLI runner (`@itsaplan/runner`) sobre Bun/Elysia/SQLite. Refuerza que nuestro diferenciador real debe ser **UX local-first instantánea + Drafts/Changesets estilo Confluence + BYOC Convex + pricing transparente sin seats**.

## Decisiones cerradas con el usuario (2026-12-08)

- **Codename de trabajo:** `Rumik` (`rumik-workspace`) (sujeto a evolución conforme avance el design).
- **Frontend & Design System:** React 19 + **TanStack Start** (SSR/full-stack en Web + **SPA mode** en Desktop/Mobile) + **StyleX + Base UI (`stylexui.dev`)** (sin mezclar Tailwind; tokens CSS nativos para temas estilo Obsidian; cards limpios por defecto pero 100% configurables por equipo).
- **Desktop & Mobile:** **Tauri v2** (backend Rust + SQLite `sqlx` + OS Keychain + Web/Desktop/Mobile con ~95% código React compartido). GPUI descartado para MVP (queda solo como opción lejana futura).
- **Local-First & Sync:** **TanStack DB stack oficial** (`@tanstack/db` + `@tanstack/convex-db-collection` + `@tanstack/browser-db-sqlite-persistence` + `@tanstack/offline-transactions`) encapsulado detrás de la interfaz `LocalStore` de `@rumik/core`, más **Tiptap + Yjs** acotado solo a cuerpos de documentos COLD abiertos.
- **UX de documentos COLD:** **Version-Hinted Adaptive** (`0 ms` si fresco; espera máx `150 ms` si stale y online para pintar sin salto; `0 ms` fallback si offline).
- **Licencia y crecimiento:** **MIT** para todo el core open source (`packages/*`, `apps/*`, `convex/`, CLI, MCP, `./rumik setup` BYOC) — apuesta deliberada por adopción, sponsors y co-marketing con Convex (estilo Threadbear / T3 Code); monetización vía **Managed Cloud**, **Managed BYOC** y pack comercial opcional `ee/`.
- **Drivers SQLite y CLI:** Web = `wa-sqlite`/OPFS vía `@tanstack/browser-db-sqlite-persistence`; Desktop/Mobile (Tauri v2) = Rust `tauri-plugin-sql` (`sqlx`); CLI/MCP = `bun:sqlite` + **Reylo (`colinhacks/reylo`)** como default para SQL type-safe y búsqueda FTS5.

## Preguntas abiertas (para auditoría con Fable + Spikes Fase 0)

- **Resultados medidos de Fase 0:** compatibilidad `@convex-dev/better-auth` en Convex self-hosted Docker (Step 0.1), benchmark de TanStack DB SQLite OPFS + `@tanstack/convex-db-collection` en 100k issues (Step 0.2), contención de `workspaceSeq` (Step 0.3), overhead de Log Streams metering (Step 0.4) y TanStack Start SPA en protocolos `tauri://` (Step 0.5).
- **Contratos finos para ejecución Sonnet + Haiku:** Fable auditará los 8 ADRs y detallará contratos exactos (schemas Convex, tipos de `@rumik/core`, máquina de estados de sync/outbox/publish, contratos CLI/MCP) antes de bajar a un plan de ejecución (`cs-write-execution-plan`).
- **Nombre comercial final y dominio** (usando `Rumik` (`rumik-workspace`) como codename hasta cerrar iteración de diseño).
- **Precio real y unidad de facturación:** Definir tras 2 semanas de dogfooding y metering real en Niway (Step 2.5).

## Correcciones y cautelas vigentes

- Los escenarios sintéticos de 1,000 usuarios en `08-pricing-and-unit-economics.md` siguen siendo estimaciones parciales (excluyen auth compute, action compute, búsqueda avanzada, log stream egress, soporte y pagos) — no usarlos como precios comerciales antes de medir.
- No afirmar ausencia de competidores AI-native (ya existe `itsaplan.dev`).
- No prometer atomicidad ilimitada en `Publish` masivos ni borrado instantáneo en dispositivos desconectados tras revocación offline.
