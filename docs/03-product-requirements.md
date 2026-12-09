# Requisitos del producto

## MVP personal

- Workspaces, equipos/proyectos, issues/subissues, labels, prioridades, estados configurables, responsables, dependencias, comentarios, lista y kanban.
- Edición rápida, búsqueda y filtros locales, shortcuts, navegación accesible, vistas configurables.
- Historial y drafts con diff, publish y discard; edición cotidiana live sin publicar manualmente.
- SDK, CLI, MCP, importación desde Linear, API y webhooks básicos.
- Persistencia local y sincronización incremental; indicadores offline, pending, conflict, synced.
- Autenticación y autorización por workspace, onboarding BYOC, exportación de datos.
- Metering básico desde el primer día.

## Flujo de trabajo inicial (configurable)

Backlog → Spec Review → Ready → In Progress → Code Review → Manual QA → Done; Changes Requested, Canceled y Duplicate como estados alternativos. Ideas → especificación → aprobación humana → implementación → PR → revisión → QA → merge. No hardcodear el flujo de Niway para todos.

## Criterios de aceptación

Crear/editar issues sin red y recuperar cambios tras reiniciar; dos clientes convergen tras reconectar; usuario puede revisar cambios de agente antes de publicar; permisos se verifican en servidor; exportación preserva relaciones e historial; UI/CLI/MCP observan el mismo contrato. Medir latencia local y de sync; fijar SLO tras benchmark.

## Después del MVP

Cycles, roadmap, GitHub profundo, documentos colaborativos, SSO/SCIM, auditoría empresarial, hosting administrado dedicado. No construir chat, IDE ni ejecución de agentes generalista inicialmente.
