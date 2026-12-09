# Plan de Validación y Backlog por Fases (Fase 0 → Fase 4)

> Documento operativo para ejecutar por steps tras la revalidación de arquitectura con Fable. Respeta `AGENTS.md`: **no escribir código de producto ni contratar/desplegar servicios antes de aprobar ADRs y cerrar los gates de Fase 0**.

---

## Fase 0 — Validación Técnica y Benchmarks (1–2 semanas)

Objetivo: eliminar las 6 incógnitas de mayor riesgo **antes** de escribir el MVP, dejando evidencia medible en `docs/evidence/`.

| Step    | Spike / Validación                                      | Qué prueba exactamente                                                                                                                                                                                                                                        | Evidencia requerida (Gate de salida)                                                                    |
| ------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **0.1** | **Auth descentralizada (`@convex-dev/better-auth`)**    | Correr Better Auth dentro de Convex Cloud **y** Convex self-hosted Docker: login Google OAuth, config OIDC (Okta/test IdP), `@better-auth/api-key` con scopes, y Device Flow para CLI.                                                                        | Repo de spike + tabla pasa/falla por plugin en Cloud vs. self-hosted (`AC1`).                           |
| **0.2** | **Sync + Local Store + Benchmark 100k issues**          | Comparar **(A)** oplog/outbox ligero + SQLite OPFS + Yjs solo en docs vs. **(B)** `@trestleinc/replicate` vs. **(C)** TanStack DB (`@tanstack/convex-db-collection`) bajo: 100k issues, 500 cold docs, 3→5 items, offline +1 item → 6 items, y kill mid-sync. | Reporte de calls, DB I/O, egress, memoria móvil, p50/p95/p99 y decisión final de motor (`AC2`).         |
| **0.3** | **Contención de `workspaceSeq`**                        | Simular 50 agentes + 100 humanos mutando el mismo workspace concurrentemente en Convex.                                                                                                                                                                       | Medir tasa de OCC retries; decidir si basta `workspaceSeq` o pasar a `projectSeq` (ADR-0001).           |
| **0.4** | **Metering sin write amplification**                    | Activar Convex Log Streams hacia webhook local/Axiom con tag `{ "_m": 1, "ws", "act", "op" }` y cruzar `request_id` con `database_io_read_bytes`, `database_io_write_bytes`, `execution_time_ms`.                                                             | Prueba de atribución por `workspaceId`, overhead de egress (< 2%) y conciliación vs. dashboard (`AC3`). |
| **0.5** | **Convex Platform APIs & Pricing vigentes**             | Revisar términos comerciales de OAuth Team Tokens (1-click BYOC), límites reales de concurrencia S16/S256, límites de mutación por transacción (tamaño máximo de `Publish` atómico) y cuotas por cuenta/deployment.                                           | Memo verificado con URLs oficiales y fecha; actualiza `docs/08-pricing-and-unit-economics.md`.          |
| **0.6** | **Revalidación final con Fable + cierre de decisiones** | Revisar ADRs 0001–0007, elegir licencia definitiva (ADR-0007), elegir UX de cold doc (SWR vs. short-timeout), y fijar marca/nombre definitivo del repo.                                                                                                       | ADRs marcados `accepted` y registro actualizado en `docs/11-decisions-and-open-questions.md`.           |

---

## Fase 1 — Vertical Slice Personal (Semanas 2–4)

Objetivo: tener algo **funcionando desde el inicio** que ya sienta velocidad de Linear, sobre los 3 cimientos correctos (IDs lógicos, Core SDK, Auth local en Convex).

| Step    | Entregable                                     | Criterios de aceptación clave                                                                                                                                                                                         |
| ------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1.1** | **Monorepo + `packages/core` (SDK base)**      | Tipos de dominio, generador UUIDv7 (`logicalId`), esquemas Zod, builders de comandos y suite de contract tests (`AC4`).                                                                                               |
| **1.2** | **Backend Convex + `@convex-dev/better-auth`** | Tablas (`workspaces`, `memberships`, `projects`, `issues`, `docs`, `statuses`, `labels`, `comments`, `dependencies`, `operations`), `headRev`, `workspaceSeq`, RBAC en servidor y login Google/GitHub/OIDC (`AC5`).   |
| **1.3** | **UI Web MVP (HOT Board + Lista + Shortcuts)** | Crear/editar issues, estados configurables (incl. template de flujo Niway sin hardcodearlo), prioridades, labels, vista Lista + Kanban con actualización en vivo del tablero activo, y navegación rápida por teclado. |
| **1.4** | **Self-hosted Docker verify**                  | Levantar todo el stack contra Convex self-hosted Docker con cero llamadas a servicios de Niway.                                                                                                                       |

**Gate de salida Fase 1:** usabilidad real en un proyecto interno de prueba con latencia local medida y cero fallos de autorización en tests de integración.

---

## Fase 2 — Local-First Offline, Drafts estilo Confluence, CLI/MCP y Dogfood Niway (Semanas 5–8)

Objetivo: reemplazar Linear en el trabajo diario de Niway y conectar `Agent Runner` y `Wachiman` como consumidores externos vía CLI/MCP.

| Step    | Entregable                                             | Criterios de aceptación clave                                                                                                                                                                                                  |
| ------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **2.1** | **Local Store + Outbox + Tiered Sync (HOT/WARM/COLD)** | Persistencia SQLite/OPFS, búsqueda y filtros 100% locales, outbox idempotente por `operationId`, cold docs con Version-Hinted SWR y auto-unsubscribe al cerrar (`AC6`, `AC7`).                                                 |
| **2.2** | **Confluence Private Drafts & Changesets**             | Tablas y queries aisladas por `(workspaceId, ownerId)`, overlay de diff en UI (`+N creados · M editados · conflictos`), `Discard` y `Publish` atómico/por lotes con revalidación de permisos (`AC8`).                          |
| **2.3** | **CLI (`ol`) + MCP Server + Claim Leases**             | CLI con `--json`, exit codes, `auth login` (Device Flow), `issue list/create`, `project next`, `draft create/diff/publish`, `playbook get`; MCP server con scopes mínimos y `draft-by-default`; Claim Leases atómicos (`AC9`). |
| **2.4** | **Skills, Playbooks & Importador de Linear**           | Editor versionado de skills/playbooks/conventions (tratados como datos no confiables) + importador reproducible desde Linear preservando historial/relaciones + exportador portable (`AC10`).                                  |
| **2.5** | **Dogfooding en Niway + Metering inicial**             | Conectar `Agent Runner` y `Wachiman` vía CLI/MCP/webhooks; medir consumo real durante 2 semanas con uso intensivo de agentes para calibrar costos reales.                                                                      |

**Gates de salida Fase 2 (estrictos):**

- No activar modo offline por defecto hasta pasar suite de chaos testing (cierre inesperado, offline prolongado, duplicados, 2 escritores, pérdida de red durante `Publish`, revocación de permisos).
- No fijar precios públicos antes de capturar 2 semanas de telemetría real en Niway.

---

## Fase 3 — Alpha Pública BYOC & Self-Hosted (Mes 2–4)

- Onboarding BYOC en 1 clic vía Convex OAuth Platform APIs (o guía reproducible con Deploy Key).
- Colaboración multi-usuario pulida, `reviewerIds` opcionales en drafts, webhooks firmados y auditoría de seguridad (prompt injection, aislamiento, revocación).
- Empaquetado Desktop (Tauri/Electron) y validación Mobile (PWA / Expo) usando el mismo `@open-linear/core`.
- Documentación viva completa (`docs/features/*.md` por cada subsistema que aterrice en `main`, siguiendo `cs-document-feature`, absorbiendo y eliminando las specs efímeras).

---

## Fase 4 — Managed Cloud, Metering Observatory y Migraciones Bridge (Mes 4–8+)

- **Control Plane opcional** (repo separado / comercial): `WorkspaceDeployment` (`routingEpoch`), pipeline de Convex Log Streams → `UsageBucket`, Infrastructure Observatory (MRR, COGS, margen por tenant).
- Billing híbrido (cuota base + excedentes reconciliados contra factura real + alertas y degradación segura sin perder datos ni bloquear export).
- Herramienta probada de migración Pool → Isolated / BYOC con pruebas periódicas de restore (RPO/RTO medidos).
- Storage adapter opcional para Cloudflare R2 detrás de la interfaz de attachments.

---

## Cómo evolucionará esta memoria documental (`cs-document-feature` + `cs-knowledge-hub`)

1. **Ahora (diseño):** Las decisiones viven en `docs/adr/0001`–`0007`, los invariantes transversales en `docs/architecture.md`, la spec en `docs/specs/` y este plan en `docs/plans/`.
2. **Al construir cada subsistema (Fase 1+):** Cada feature que aterriza en `main` crea/actualiza su documento vivo `docs/features/<slug>.md` (≤ 120 líneas, con `paths:` reales para auditoría automática con Wachiman) y elimina su spec efímera.
3. **Al cerrar cada validación/fase:** Lecciones reutilizables (product-agnostic, ej. patrones de Convex Log Streams metering o `@convex-dev/better-auth` en self-hosted) pueden destilarse al `general-knowledge` hub (`cs-knowledge-hub` / `cs-distill-lesson`).
