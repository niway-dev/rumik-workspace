# Arquitectura de sistema

Propuesta inicial, no ADR aprobada en todos sus detalles.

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

Convex gestiona queries reactivas, mutations, índices, jobs y persistencia remota. React es candidato natural; SQLite para desktop/mobile e IndexedDB u OPFS para web son candidatos, no selección final. Evaluar adapters y compartir contratos TypeScript sin asumir que todos los runtimes pueden compartir la misma base local.

Entidades propuestas: Workspace, Membership, Project, Issue, Status, Label, Comment, Dependency, Attachment, Skill, Playbook, Changeset, Operation, Revision, SyncCheckpoint, Deployment, UsageBucket. IDs lógicos estables independientes de IDs internos de Convex. Índices por workspace y patrones de acceso; paginación, consultas acotadas. Validación y autorización en servidor, no confiar en SDK o cliente. Separar identidad, membresía, rol, actor agente y credenciales revocables.

Control plane opcional: routing, versiones, provisioning, billing y administración. Data plane: datos del trabajo. Instancias comunitarias deben funcionar sin control plane de Niway. No exponer secretos de despliegue a clientes. Definir auth, backups, restore, observabilidad, compatibilidad de schema y actualizaciones.

Storage: Convex por defecto para minimizar onboarding. R2 opcional más adelante; adapter con upload/download/delete, metadatos y autorización. Evaluar URLs firmadas, CORS, migración, limpieza y costos. No introducir R2 obligatorio.

Referencias a verificar: https://docs.convex.dev/ ; https://docs.convex.dev/platform-apis/overview ; https://github.com/convex/convex-backend/tree/main/self-hosted
