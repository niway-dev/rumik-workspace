# Local-first, reactividad y versionado

Local-first es una decisión de UX, no solo offline. Separar persistencia local, sincronización reactiva y versionado. Convex no debe asumirse como motor offline persistente completo.

## Modos

Live: edición optimista local, outbox persistente, sincronización automática. Draft: cambios privados agrupados en changeset, diff, revisión, publish/discard. Agentes pueden preparar muchos cambios sin hacer visible cada paso. Un publish puede ser una mutation acotada o un protocolo por lotes; no prometer atomicidad ilimitada.

## Protocolo candidato

1. Bootstrap paginado de snapshot autorizado y checkpoint.
2. Aplicar operaciones locales con operationId, actor, entityId, baseRevision y payload.
3. Persistir outbox antes de confirmar edición; reintentos idempotentes.
4. Validar permisos, invariantes y revisión en servidor.
5. Recibir cambios incrementales mediante suscripción Convex; reconciliar con pendientes.
6. Confirmar checkpoint y eliminar pendientes confirmados; conservar historial según política.

Conflictos: evaluar merge por campo para campos independientes, revisión explícita para cambios incompatibles, CRDT solo donde aporte valor (texto colaborativo). Definir tombstones, ordenamiento, dependencias, borrados, cambios de permisos, expiración de checkpoints, recuperación y compactación. No usar reloj de cliente como autoridad. Revocación offline no puede borrar instantáneamente copias desconectadas; definir cifrado, sesión y política de caché.

Versionado: cambiosets con autor, base, operaciones y estado; historial de revisiones, diff, undo mediante nueva operación y rollback autorizado. Publicación debe revalidar permisos y conflictos. Separar cambios privados de datos compartidos; decidir si drafts se sincronizan entre dispositivos.

Candidatos a investigar, no dependencias aprobadas: https://github.com/trestleinc/replicate y https://convex-localfirst.vercel.app/docs . Auditar mantenimiento, licencia, soporte de plataformas y semántica de conflictos.

Pruebas: cierre inesperado, offline prolongado, duplicados, desorden, dos escritores, pérdida de conexión durante publish, cambio de permisos, migración de schema, bootstrap grande, rollback. Medir I/O y fanout: batching reduce llamadas, no necesariamente escrituras ni egress.
