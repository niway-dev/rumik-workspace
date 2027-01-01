# Roadmap

Estado: la licencia ya está decidida (AGPL-3.0, con CLI, MCP y SDK en MIT) y el desktop Tauri existe en el repositorio y muestra los issues desde su réplica local. Las fases siguen el orden de capas del [diseño de datos aprobado](specs/2026-12-09-scoped-data-model-design.md), que es el plan detallado; las decisiones viven en `docs/features/` y en [architecture.md](architecture.md).

Fase 0: validar mercado, Convex pricing/API, prototipo de IDs, scopes y permisos, el spike de ida y vuelta Markdown (capa 1) y benchmark. Fase 1: contrato de datos (capa 2), issues core y drafts privados (3a), sync por scope con réplica SQLite (3b), mover issues entre equipos (4), vistas guardadas (5), sprints (6), UI local optimista. Fase 2: banco de docs con espejo de archivos (7), agentes delegados y leases (8), GitHub por estado de PR (9), CLI/MCP, importación y metering; dogfood Niway. Fase 3: alpha pública BYOC, permisos, export/restore, onboarding y seguridad. Fase 4: managed cloud, billing, cuotas, soporte, migraciones aisladas. Fase 5: enterprise, mobile completo según validación, edición colaborativa en vivo, sincronización de issues con GitHub y R2 opcional.

Estimaciones previas no comprometidas: prototipo 1–2 semanas, MVP personal 4–8 semanas, alpha 2–4 meses, comercial 4–8+ meses. Un dev con agentes no elimina complejidad de sync y operación.

Gates: no lanzar offline hasta pasar pruebas de pérdida de datos; no cobrar usage hasta reconciliar medición; no prometer migración hasta probar restore/cutover; no vender SLA sin capacidad operativa. Priorizar UX sobre paridad con Plane.
