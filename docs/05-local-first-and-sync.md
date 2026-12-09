# Local-first, reactividad y versionado

Local-first es una decisión de UX, no solo offline. Separar persistencia local, sincronización reactiva y versionado. Convex no debe asumirse como motor offline persistente completo.

## Modos

Live: edición optimista local, outbox persistente, sincronización automática. Draft: cambios privados agrupados en changeset, diff, revisión, publish/discard. Agentes pueden preparar muchos cambios sin hacer visible cada paso. Un publish puede ser una mutation acotada o un protocolo por lotes; no prometer atomicidad ilimitada.

## Protocolo candidato

1. Bootstrap paginado del snapshot autorizado, un cursor por scope que el miembro puede leer (`ws`, sus equipos, `user:<memberId>`) y una versión de acceso que el cliente reconcilia antes de sincronizar.
2. Aplicar operaciones locales con operationId, actor, entityId, baseRevision y payload.
3. Persistir outbox antes de confirmar edición; reintentos idempotentes.
4. Validar permisos, invariantes y revisión en servidor.
5. Recibir cambios incrementales por scope (`workspaceId`, `scopeKey`, `seq > cursor`) mediante suscripción Convex, incluidos eventos de salida y de entrada cuando una fila cambia de scope o se revoca el acceso; reconciliar con pendientes. Los cuerpos de documentos y los comentarios no viajan por este feed: se cargan al abrir y con una descarga de baja prioridad en desktop.
6. Confirmar el cursor de cada scope y eliminar pendientes confirmados; conservar historial según política.

Conflictos: evaluar merge por campo para campos independientes, revisión explícita para cambios incompatibles, CRDT solo donde aporte valor (texto colaborativo). Definir tombstones, ordenamiento, dependencias, borrados, cambios de permisos, expiración de checkpoints, recuperación y compactación. No usar reloj de cliente como autoridad. Revocación offline no puede borrar instantáneamente copias desconectadas; definir cifrado, sesión y política de caché.

Versionado: cambiosets con autor, base, operaciones y estado; historial de revisiones, diff, undo mediante nueva operación y rollback autorizado. Publicación debe revalidar permisos y conflictos. Separar cambios privados de datos compartidos; los drafts se sincronizan entre los dispositivos y agentes del dueño dentro del scope `user:<memberId>` y nadie más los ve hasta el publish.

El feed filtrado por scope es propio del diseño de datos; las librerías `trestleinc/replicate` y `convex-localfirst` no cubren ese filtrado y quedan solo como referencia de investigación (https://github.com/trestleinc/replicate, https://convex-localfirst.vercel.app/docs), no como dependencias.

Pruebas: cierre inesperado, offline prolongado, duplicados, desorden, dos escritores, pérdida de conexión durante publish, cambio de permisos, migración de schema, bootstrap grande, rollback. Medir I/O y fanout: batching reduce llamadas, no necesariamente escrituras ni egress.
