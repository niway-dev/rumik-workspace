# Agent-native: SDK, CLI, MCP, skills y playbooks

Construir ambos CLI y MCP sobre un SDK común. CLI primero como interfaz automatizable, MCP para descubrimiento estructurado e integración con ADEs. UI comparte comandos y validación, pero servidor sigue siendo autoridad.

Comandos ilustrativos (no API existente):

```
work issue list --status ready --json
work issue create --title "Fix OAuth"
work project next --json
work draft create
work draft diff
work draft publish
work playbook get feature-development
```

CLI: JSON estable, exit codes, stdin, no prompts en modo CI, auth segura, idempotencia y selección de workspace. MCP: herramientas pequeñas con schemas, paginación, permisos mínimos, lectura/escritura separadas y publish explícito. No asumir que MCP siempre consume más tokens; medir según cliente.

Skills: instrucciones reutilizables, versionadas y editables. Playbooks: pasos, roles, precondiciones, gates, resultados y dependencias; convenciones de proyecto y formatos de tickets. No ejecutar contenido no confiable automáticamente; tratar instrucciones de workspace como datos, proteger contra prompt injection y limitar capacidades.

Ejemplo de playbook: idea → refine spec → human approval → implementation → PR → review → QA. Agente puede consultar siguiente tarea elegible, reclamarla con lease (propuesta), preparar changeset, solicitar aprobación y publicar. Registrar actor y provenance. Evitar carreras entre agentes.

Integraciones opcionales: Agent Runner consume Ready y reporta PR; Wachiman aporta quality gates; Notekeeper aporta decisiones y contexto. No acoplar el núcleo a estas herramientas.
