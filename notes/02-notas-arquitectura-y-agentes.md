# 02 — Arquitectura: Local-first, Agentes, Changesets y Control Plane

> Notas arquitectónicas sobre local-first con Convex, SDK compartido para CLI/MCP/UI, skills/playbooks, flujo de publicación con changesets y separación Control Plane / Data Plane.

## 1. Por qué Local-first + Convex

Local-first no es solo para trabajar sin internet, sino una decisión arquitectónica para lograr:

- UX instantánea (sin latencia de red en interacción diaria).
- Edición flexible y versionado.
- Mejor interacción entre humanos y agentes (los agentes pueden trabajar sobre cambios locales y publicarlos después, similar a Git).
- Menor costo de infraestructura al resolver operaciones de lectura/edición en local.

**Convex** se encarga de la infraestructura reactiva, persistencia remota y colaboración en tiempo real.

### Tres conceptos arquitectónicos separados

Son complementarios, pero ninguno proporciona automáticamente los otros dos:

1. **Local-first:** persistencia y edición local.
2. **Real-time:** sincronización reactiva entre clientes mediante Convex.
3. **Versioning:** historial, changesets, diffs, restauración y publicación.

## 2. Core SDK compartido: CLI, MCP y UI

CLI y MCP no compiten; resuelven necesidades distintas, por lo que conviene construir ambos sobre un mismo núcleo.

| Capacidad                             | CLI                    | MCP                      |
| ------------------------------------- | ---------------------- | ------------------------ |
| Uso desde terminal                    | Excelente              | Limitado                 |
| Automatización con scripts            | Excelente              | Media                    |
| Descubrimiento de herramientas por IA | Mediante documentación | Nativo                   |
| Integración con ADEs                  | Buena                  | Muy buena                |
| Pipelines y CI/CD                     | Excelente              | Media                    |
| Composición con otras herramientas    | Excelente              | Buena                    |
| Uso humano                            | Excelente              | Indirecto                |
| Ejecución local                       | Sí                     | Sí, con transporte local |

### Capas propuestas

```text
┌─────────────┐   ┌─────────────┐   ┌─────────────┐
│     CLI     │   │     MCP     │   │  React UI   │
└──────┬──────┘   └──────┬──────┘   └──────┬──────┘
       └─────────────────┼─────────────────┘
                         ▼
         ┌───────────────────────────────┐
         │           Core SDK            │
         │ Commands · Validation ·       │
         │ Permissions · Changesets      │
         └───────────────┬───────────────┘
                         ▼
         ┌───────────────────────────────┐
         │   Local Store + Sync Engine   │
         │ Drafts · History · Outbox ·   │
         │ Conflict resolution           │
         └───────────────┬───────────────┘
                         ▼
         ┌───────────────────────────────┐
         │            Convex             │
         │ Remote persistence ·          │
         │ Reactivity · Collaboration    │
         └───────────────────────────────┘
```

- Evita duplicar lógica entre MCP, CLI y frontend.
- El CLI ofrece una ventaja adicional para agentes: se les puede dar un skill pequeño con los comandos relevantes en vez de cargar siempre todas las definiciones de herramientas MCP (el ahorro real de tokens depende del cliente y de cómo descubra las herramientas).

## 3. Skills, Playbooks y Conventions (filosofía tipo Pad)

Un proyecto no debe contener únicamente tickets, sino también **cómo debe ejecutarse el trabajo**:

```text
workspace/
├── skills/
│   ├── create-feature.md
│   ├── investigate-bug.md
│   └── refine-spec.md
├── playbooks/
│   ├── feature-development.yaml
│   ├── bug-fix.yaml
│   └── release.yaml
└── conventions/
    ├── issue-format.md
    └── acceptance-criteria.md
```

- Editables desde la UI, versionados y consultables por agentes vía CLI o MCP.
- Convierte al gestor de proyectos en algo mucho más rico que un CRUD de tickets, sin tener que convertirlo en otro orquestador de agentes.

## 4. Sistema de Publish y Changesets (Live vs Draft)

Ejemplo de uso: un agente reorganiza un proyecto entero, refina 20 tickets, crea 10 subtareas y ajusta dependencias. En vez de mutar el estado compartido inmediatamente, genera un **changeset** revisable antes de publicar (ej.: `+10 issues created, 20 modified`, con opciones `Discard` / `Publish 30 changes`).

### Dos modos de trabajo

| Live editing                    | Draft editing                   |
| ------------------------------- | ------------------------------- |
| Cambios visibles inmediatamente | Cambios privados hasta publicar |
| Colaboración cotidiana          | Planificación y cambios masivos |
| Actualizaciones pequeñas        | Operaciones de agentes          |
| Sincronización automática       | Publicación explícita           |
| Historial de modificaciones     | Diff completo antes de publicar |

- La edición normal se siente como Linear (sin forzar publish en cada cambio).
- El modo draft es una capacidad adicional para planificación masiva y propuestas de agentes.

## 5. Ventaja económica de Local-first

| Operación                        | Remote-first             | Local-first          |
| -------------------------------- | ------------------------ | -------------------- |
| Buscar issues descargados        | Query remota             | Búsqueda local       |
| Filtrar y ordenar                | Potencial query remota   | Local                |
| Cambiar de vista                 | Suscripción remota       | Datos locales        |
| Editar un draft 30 veces         | Potenciales 30 mutations | Cambios locales      |
| Publicar un changeset            | Varias mutations         | Batch de operaciones |
| Consultar historial sincronizado | Query remota             | Lectura local        |
| Trabajar offline                 | Limitado                 | Disponible           |

> **Nota técnica a validar:** aunque agrupar operaciones reduce potencialmente las llamadas, no elimina el costo de escribir los datos ni de actualizar las suscripciones afectadas. Debe medirse con carga real.

## 6. Control Plane vs Data Plane (migración diseñada desde el día 1)

Separar la capa de control de los deployments de datos permite mover un workspace entre infraestructura compartida, aislada o del cliente sin que el cliente deba cambiar de app.

```text
┌──────────────────────────────────────────────────────────┐
│                   Niway Control Plane                    │
│   Billing · Provisioning · Deployments · Versions ·      │
│                        Routing                           │
└───────────┬──────────────────┬──────────────────┬────────┘
            ▼                  ▼                  ▼
   ┌────────────────┐ ┌────────────────┐ ┌────────────────┐
   │  Shared Cloud  │ │ Isolated Cloud │ │ Customer Cloud │
   │ Small tenants  │ │ Large tenants  │ │  BYOC tenants  │
   └────────────────┘ └────────────────┘ └────────────────┘
            ▲                  ▲                  ▲
            └──────────────────┼──────────────────┘
                               │
               ┌───────────────────────────────┐
               │       Universal Client        │
               │ Desktop · Web · Mobile ·      │
               │          CLI · MCP            │
               └───────────────────────────────┘
```

### Modelo conceptual de routing

```ts
type WorkspaceDeployment = {
  workspaceId: string;
  deploymentUrl: string;
  hostingMode:
    | "shared"
    | "isolated"
    | "customer-owned"
    | "self-hosted";
  schemaVersion: string;
};
```

### Flujo de migración de un tenant

1. Crear el nuevo deployment.
2. Desplegar el mismo backend.
3. Exportar los datos del tenant.
4. Importar y verificar los datos y archivos.
5. Reconciliar los cambios pendientes.
6. Actualizar el routing del workspace.
7. Los clientes se reconectan.
8. Conservar temporalmente la instancia anterior para rollback.

**Puntos críticos a diseñar explícitamente:** identificadores estables, checkpoints de sincronización, autenticación y deduplicación de operaciones. (No asumir que cambiar una URL de Convex funciona automáticamente, aunque local-first ayuda a que el usuario siga editando durante la migración.)

## 7. Los 12 principios del producto

| Principio                    | Decisión                                        |
| ---------------------------- | ----------------------------------------------- |
| **Open source**              | El núcleo debe ser abierto                      |
| **Local-first**              | La experiencia no depende de la latencia de red |
| **Reactive**                 | Convex para colaboración en tiempo real         |
| **Versioned**                | Historial, drafts, diffs y publish              |
| **Agent-native**             | CLI, MCP, skills y playbooks                    |
| **Universal**                | Web, desktop y mobile                           |
| **Infrastructure ownership** | El cliente puede utilizar su propia cuenta      |
| **No per-seat pricing**      | Usuarios y agentes ilimitados                   |
| **Usage-based**              | Cobro proporcional al consumo                   |
| **Portable**                 | Migración entre modalidades de hosting          |
| **Observable**               | Costos y consumo visibles                       |
| **Sustainable**              | Cada cliente debe tener una economía sostenible |
