# Requisitos del producto

## MVP personal

- Workspaces, equipos (con visibilidad por equipo: cada miembro ve los equipos a los que fue añadido y los admins ven todos), proyectos, issues/subissues, labels, prioridades, estados configurables, responsables, dependencias, comentarios, lista y kanban.
- Edición rápida, búsqueda y filtros locales, shortcuts, navegación accesible, vistas configurables.
- Historial y drafts con diff, publish y discard; edición cotidiana live sin publicar manualmente.
- SDK, CLI, MCP, importación desde Linear, API y webhooks básicos.
- Persistencia local y sincronización incremental; indicadores offline, pending, conflict, synced.
- Autenticación y autorización por workspace y por equipo, verificadas en el servidor; onboarding BYOC, exportación de datos.
- Metering básico desde el primer día.

## Flujo de trabajo inicial (configurable)

Backlog → Spec Review → Ready → In Progress → Code Review → Manual QA → Done; Changes Requested, Canceled y Duplicate como estados alternativos. Ideas → especificación → aprobación humana → implementación → PR → revisión → QA → merge. No hardcodear el flujo de Niway para todos.

## Criterios de aceptación

Crear/editar issues sin red y recuperar cambios tras reiniciar; dos clientes convergen tras reconectar; usuario puede revisar cambios de agente antes de publicar; permisos se verifican en servidor; exportación preserva relaciones e historial; UI/CLI/MCP observan el mismo contrato. Medir latencia local y de sync; fijar SLO tras benchmark.

## Después del MVP

Sprints por equipo, banco de documentos con espejo de archivos `.md` y estado de pull requests de GitHub ya están en el [diseño de datos aprobado](specs/2026-12-09-scoped-data-model-design.md) (capas 6, 7 y 9), no en esta lista. Después: edición colaborativa en vivo, sincronización de issues y campos con GitHub, roadmaps e iniciativas, invitados, SSO/SCIM, auditoría empresarial, hosting administrado dedicado. No construir IDE ni ejecución de agentes generalista inicialmente; chat tipo Slack queda fuera de `rumik-workspace` de forma permanente (app separada del ecosistema si se construye en el futuro).
