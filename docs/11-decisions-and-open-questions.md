# Dirección del producto y preguntas abiertas

> Actualizado: 2026-12-13. Este documento guarda la dirección del producto, la investigación verificada, las preguntas de negocio abiertas y las cautelas. Las decisiones técnicas no viven aquí: el modelo de datos y la sincronización están en el [diseño de datos aprobado](specs/2026-12-09-scoped-data-model-design.md), las reglas transversales en [architecture.md](architecture.md) y, a medida que se construyan, las decisiones de cada feature en `docs/features/`.

## Dirección definida por el usuario

- Open source con licencia MIT; núcleo 100% independiente de Niway (sin BD central obligatoria). Los servicios comerciales (managed cloud, managed BYOC, pack enterprise opcional) quedan fuera del núcleo.
- Convex como backend inicial; onboarding BYOC sencillo, self-hosted real, cloud opcional y administración de instancias.
- Evitar pricing por seats (usuarios y agentes ilimitados; cobro por consumo / servicios).
- Local-first por UX instantánea, control de costos y versionado; web/desktop/mobile.
- **Drafts estilo Confluence:** los borradores y changesets son privados para su autor (accesibles entre sus dispositivos y agentes) y se vuelven visibles para el equipo al hacer `Publish`.
- **Suscripciones acotadas:** el tablero activo va en tiempo real, pero sin suscribirse permanentemente a cuerpos de documentos cerrados ni a canales masivos inactivos.
- **Auth descentralizada:** Better Auth dentro de cada deployment Convex, sin depender del proveedor ni de la BD central de Niway.
- Agentes nativos: CLI + MCP sobre un núcleo compartido, skills y playbooks; R2 para evaluar después.
- **Chat fuera del núcleo (app separada):** nunca se incorporará chat tipo Slack dentro de `rumik-workspace` (el workspace conserva solo comentarios en contexto sobre issues/docs/drafts e integraciones/webhooks opcionales). Si en el futuro (post-tracción de Rumik Work) se construye chat, será una app separada del ecosistema (modelo Notion + Notion Calendar/Mail) sobre bases de datos BYOC Convex distribuidas propiedad del cliente, aislando fanout, costos y retención.
- **Cinco formatos abiertos canónicos y hojas de cálculo nativas (`.md`, `.json`, `.sql`, `.csv`, `.xlsx`):** Rumik no construirá ni mantendrá un clon de Excel ni bases de datos propietarias con fórmulas. `.csv` y `.xlsx` son artefactos COLD inmutables que conservan sus bytes originales (nunca convertir `.xlsx ↔ .csv` internamente): visor virtualizado con recálculo vía **IronCalc** (Rust/WASM MIT/Apache-2.0, solo lectura/recálculo), _"Abrir en Excel / LibreOffice"_ con watcher y recuperación en Tauri, **Draft / Diff celda-a-celda / Publish** + advisory leases, descargas privadas vía tickets de un solo uso y seguridad estricta (sin `.xlsm`/macros, límites anti-ZIP-bomb/XXE, fórmulas de red bloqueadas). Ver [diseño de artefactos tabulares](specs/2026-12-12-tabular-artifacts-design.md) y [plan de ejecución para Sonnet](specs/2026-12-12-tabular-artifacts-execution-plan.md).
- Nombre del producto: **Rumik** (`rumik-workspace`).

## Hallazgos verificados en investigación inicial (2026-12-08)

- **Convex Pricing & Tiers:** Free/Starter ($0 base, S16, 1M calls, 0.5 GB DB, 1 GB I/O; Starter permite pay-as-you-go), Professional ($25/dev/mes, S256, 25M calls + ~$2/M extra, 50 GB DB, 50 GB I/O + ~$0.20/GB, log streams y backups diarios), Enterprise (desde $2,500/mes). _Confirmar términos exactos y cuotas por cuenta/deployment antes de publicar precios._
- **Convex Platform APIs & Self-hosted:** Existen OAuth 2.0 Apps con team-scoped y deployment-scoped tokens + Management API para provisioning BYOC. El backend open source de Convex usa licencia **FSL Apache 2.0**, corre vía Docker con SQLite por defecto o PostgreSQL/MySQL + S3 en producción.
- **Convex Log Streams:** Emiten eventos JSON `function_execution` con `database_io_read_bytes`, `database_io_write_bytes`, `execution_time_ms`, `action_memory_used_mb`, file reads y network egress hacia Axiom, Datadog, PostHog o custom webhook (disponible en Pro+). Resuelve el dilema de metering sin escrituras extra en BD.
- **Local-first sobre Convex:** Existen `@trestleinc/replicate` (Apache-2.0, SQLite OPFS/`op-sqlite` + Yjs CRDT + tablas materializadas en Convex), `convex-localfirst`, y `@tanstack/convex-db-collection` (TanStack DB). Ninguna filtra el feed por scope, así que el diseño de datos define su propio feed; siguen solo como referencia de investigación.
- **Better Auth + Convex:** `@convex-dev/better-auth` es componente oficial; soporta Google/GitHub, `@better-auth/sso` (Okta, OIDC, SAML 2.0), `@better-auth/api-key` y OAuth 2.0 Device Flow. Queda validar compatibilidad completa en Convex self-hosted Docker.
- **Competencia verificada (`itsaplan.dev` / `PerpetualSoftware/pad`):** Ya existe un competidor AI-native open source con MCP, agentes asignables y CLI runner (`@itsaplan/runner`) sobre Bun/Elysia/SQLite. Refuerza que nuestro diferenciador real debe ser **UX local-first instantánea + Drafts/Changesets estilo Confluence + BYOC Convex + pricing transparente sin seats**.

## Preguntas abiertas

- **Resultados medidos que faltan:** compatibilidad de Better Auth en Convex self-hosted con Docker, benchmark de la réplica SQLite local con 100k issues, overhead real de los Log Streams para metering (ver [usage metering](09-usage-metering.md)) y el spike de ida y vuelta Markdown de la capa 1 del diseño de datos.
- **Dominio y marca comercial:** verificar disponibilidad del dominio y de marcas para **Rumik** antes de lanzar públicamente.
- **Precio real y unidad de facturación:** definir tras 2 semanas de dogfooding y metering real en Niway.
- **Preguntas del modelo de datos** (nombre `sprint`, aprobación de solicitudes de ingreso, carpeta del espejo, entre otras): viven con su valor por defecto en el diseño de datos aprobado.
- **Hipótesis para una futura app de chat separada (post-tracción de Rumik Work):** validar con benchmark el unit economics de Convex ante fanout de chat masivo (frente a una capa efímera para presencia/typing) y la federación de identidad y búsqueda local-first entre deployments BYOC antes de iniciar desarrollo.
- **Defaults abiertos de artefactos tabulares (ajustables antes de alpha con 1 constante):** tope inicial de upload en **12 MiB** (subible a 16 MiB tras spike S2), fórmulas de red (`WEBSERVICE`, etc.) marcadas con `#BLOCKED!` en uploads humanos vs. rechazo duro (siempre rechazo duro si las introduce un agente), `publish` y `force` solo para miembros humanos (`governance`), y atributo `Zone.Identifier` (`ZoneId=3`) en Windows para archivos de handoff subidos por otro usuario.

## Correcciones y cautelas vigentes

- Los escenarios sintéticos de 1,000 usuarios en `08-pricing-and-unit-economics.md` siguen siendo estimaciones parciales (excluyen auth compute, action compute, búsqueda avanzada, log stream egress, soporte y pagos); no usarlos como precios comerciales antes de medir.
- No afirmar ausencia de competidores AI-native (ya existe `itsaplan.dev`).
- No prometer atomicidad ilimitada en `Publish` masivos ni borrado instantáneo en dispositivos desconectados tras revocación offline.
