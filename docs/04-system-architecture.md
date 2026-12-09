# Arquitectura de sistema

Visión general. El modelo de datos detallado (scopes, equipos, sincronización) está en el [diseño de datos aprobado](specs/2026-12-09-scoped-data-model-design.md); las reglas transversales, en [architecture.md](architecture.md). El código actual sigue siendo el starter de Todo de la plantilla.

```mermaid
flowchart TD
 UI[Web / Desktop / Mobile] --> SDK[Core SDK]
 CLI[CLI] --> SDK
 MCP[MCP] --> SDK
 SDK --> Local[Local store / outbox]
 Local <--> Sync[Sync engine]
 Sync <--> Convex[Convex data plane]
 CP[Optional control plane] --> Convex
```

Convex gestiona queries reactivas, mutations, índices, jobs y persistencia remota. React 19 con TanStack Start ya está elegido (`apps/fullstack-fn-and-convex`) y el desktop es Tauri v2 con SQLite vía `rusqlite` (`apps/desktop-tauri`). Para web y mobile, IndexedDB u OPFS siguen siendo candidatos, no selección final. Evaluar adapters y compartir contratos TypeScript sin asumir que todos los runtimes pueden compartir la misma base local.

Entidades (lista completa en el diseño de datos): Workspace, Member, Team, TeamMember, TeamJoinRequest, Project, Issue, Status, Label, Comment, Sprint, View, Doc, Body, Changeset, Operation, PullRequestLink, Integration, RepoLink, AutomationRule, Skill, Playbook, Attachment, Deployment, UsageBucket. Cada fila raíz lleva un `scopeKey` (`ws`, `team:<id>` o `user:<memberId>`) y cada scope tiene su propia secuencia (`scopeSequences`). IDs lógicos estables independientes de IDs internos de Convex. Índices por workspace y scope y patrones de acceso; paginación, consultas acotadas. Validación y autorización en servidor, no confiar en SDK o cliente. Separar identidad, membresía, rol, actor agente y credenciales revocables.

Control plane opcional: routing, versiones, provisioning, billing y administración. Data plane: datos del trabajo. Instancias comunitarias deben funcionar sin control plane de Niway. No exponer secretos de despliegue a clientes. Definir auth, backups, restore, observabilidad, compatibilidad de schema y actualizaciones.

Storage: Convex por defecto para minimizar onboarding. R2 opcional más adelante; adapter con upload/download/delete, metadatos y autorización. Evaluar URLs firmadas, CORS, migración, limpieza y costos. No introducir R2 obligatorio.

Referencias a verificar: https://docs.convex.dev/ ; https://docs.convex.dev/platform-apis/overview ; https://github.com/convex/convex-backend/tree/main/self-hosted
