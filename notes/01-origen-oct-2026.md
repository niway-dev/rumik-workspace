# 01 — Visión, Origen y Contexto

> Notas consolidadas de las conversaciones originales (6–9 de octubre de 2026) y la revisión posterior al retomar la idea con el ecosistema actual de Niway.

## 1. El problema que queremos solucionar

El objetivo nunca fue simplemente clonar Linear, sino construir un **sistema de gestión de proyectos pensado para trabajar con agentes de IA**, resolviendo problemas de sincronización y dando mayor control sobre el ciclo de desarrollo de productos.

### Flujo ideal de desarrollo

1. Capturar una idea
2. IA genera un ticket
3. IA refina la especificación
4. **Tú apruebas la especificación** _(Humano)_
5. Agente implementa la feature
6. Pull Request
7. Code Review
8. **Manual QA** _(Humano)_
9. Merge & Release

### Restricciones y motivaciones clave

- Concentrarse en ideas, arquitectura y decisiones de producto mientras los agentes ejecutan el trabajo.
- Evitar conectar globalmente GitHub con Linear, dado que existen repositorios personales y corporativos que necesitan mantenerse separados.

## 2. Separación de responsabilidades (arquitectura original)

| Sistema                         | Rol                         | Responsabilidades                               |
| ------------------------------- | --------------------------- | ----------------------------------------------- |
| **Linear / Alternativa propia** | Contrato de trabajo         | Ideas, roadmap, tickets, prioridades y estados. |
| **Repositorio Git**             | Contrato técnico            | Specs, arquitectura y decisiones.               |
| **Agent Runner**                | Ejecución                   | Agentes, worktrees y tareas.                    |
| **GitHub**                      | Evidencia de implementación | Pull requests, commits, checks y merges.        |

### Decisión clave sobre documentación técnica

- El gestor de proyectos **no debe almacenar toda la documentación técnica**.
- Las especificaciones aprobadas viven dentro del repositorio, versionadas con Git.
- Convención propuesta: `docs/features/<LINEAR-ID>-<slug>.md`
- El **ID del ticket** actúa como vínculo entre todos los sistemas.

## 3. Herramientas evaluadas originalmente

| Herramienta        | Responsabilidad                   |
| ------------------ | --------------------------------- |
| Linear             | Gestión de proyectos y tickets    |
| Agent Orchestrator | Orquestación de agentes           |
| Gas Town           | Coordinación de múltiples agentes |
| Gas City           | Controller y despacho de tareas   |
| Claude Code        | Planificación e implementación    |
| Hermes             | Captura de ideas y asistencia     |
| GitHub             | Evidencia y control de código     |
| Runner propio      | Automatización local              |

- Inicialmente hubo preferencia por **Agent Orchestrator** frente a **Gas Town**.
- Luego se exploró una arquitectura con **Gas City** despachando tickets en estado `Ready`.
- La **Mac mini** actuaría como servidor de ejecución.

## 4. Evolución tras la investigación inicial (ecosistema ya construido)

En su momento se decidió seguir usando Linear y construir las piezas faltantes alrededor (incluyendo conectar Linear por MCP al workspace de NIWAY el 11 de noviembre). De ahí nacieron varias iniciativas propias:

- **Agent Runner:** daemon en TypeScript y Bun para convertir tickets en pull requests.
- **Wachiman:** motor propio de code review.
- **Notekeeper:** memoria de trabajo para conversaciones con agentes.
- **Agent Observability:** métricas, consumo de tokens y seguimiento de ejecuciones.

_(En las conversaciones originales no se cerró una comparativa formal de alternativas open source como Plane o Huly ni se tomó decisión final sobre construir un clon.)_

## 5. Nueva propuesta: AI-native Project Management

> **Tesis central:** Linear está diseñado principalmente para equipos humanos que pueden utilizar agentes. Este producto está diseñado para **equipos de agentes supervisados por humanos**.

### Pilares del concepto de producto

- **Project Management:** tickets, roadmap, milestones.
- **Spec Management:** refinamiento, aprobación y versionado.
- **Agent Management:** asignaciones, modelos y ejecuciones.
- **Observability:** costos, tokens, tiempos y errores.
- **Quality Gates:** Wachiman, tests y aprobación humana.
- **Knowledge Management:** Notekeeper, decisiones y aprendizajes.

**Atributos base:** Local-first · Self-hosted · BYOK · Multi-agent.

**Ventaja de partida:** ya somos el primer usuario real del producto, con necesidades reales, infraestructura propia y herramientas integrables progresivamente.

## 6. Tres caminos posibles a evaluar

| Enfoque                                      | Esfuerzo | Control |
| -------------------------------------------- | -------- | ------- |
| Extender Linear con herramientas propias     | Bajo     | Medio   |
| Hacer un fork de una alternativa open source | Medio    | Alto    |
| Construir nuestro propio Linear AI-native    | Alto     | Total   |

_(Nota: no necesariamente habría que reinventar toda la gestión de proyectos si se reutiliza una base o piezas existentes para enfocarse en el diferenciador: la gestión del ciclo de vida del desarrollo con agentes de IA.)_
