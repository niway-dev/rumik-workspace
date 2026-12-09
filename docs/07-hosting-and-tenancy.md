# Hosting, tenancy y migraciones

Modalidades: local-only (objetivo), BYOC Convex, self-hosted, managed shared, managed isolated y customer-owned managed. Bridge model: pool de clientes pequeños y deployments aislados para grandes. Deployment aislado lógico no equivale a hardware dedicado. No prometer infraestructura dedicada física sin validar proveedor.

Control plane registra workspaceId, deploymentUrl, hostingMode, schemaVersion, routingEpoch. Valores de `hostingMode` (diseño planeado): `shared` (pool Convex Professional con aislamiento lógico por `workspaceId` y `scopeKey`, verificado en el servidor), `isolated` (deployment lógico propio para tenants pesados o con compliance), `customer-owned` (BYOC: el cliente paga su Convex y Niway cobra una tarifa de gestión) y `self-hosted` (Docker propio). Credenciales y permisos de provisioning mínimos. BYOC: investigar OAuth/Platform APIs, creación de proyectos, deploy, auth y revocación; validar condiciones comerciales y límites. Cliente paga su cuenta directamente. Self-hosted debe tener camino documentado sin Niway.

## Migración propuesta

Provisionar destino, desplegar schema compatible, snapshot por tenant, copiar datos/archivos e historial, validar conteos y relaciones, aplicar delta o congelar escrituras durante cutover, cambiar routing epoch, reconectar clientes, deduplicar outbox, verificar y conservar rollback temporal. No permitir dos autoridades de escritura sin protocolo explícito. IDs lógicos y checkpoints portables. Definir RPO/RTO y pruebas de restore. No asumir que export/import nativo preserva IDs o filtra tenants automáticamente.

Protocolo de cutover con escritor único (diseño planeado, aún no construido):

1. Provisionar el destino y verificar el mismo `schemaVersion`.
2. Snapshot de las filas del tenant filtradas por `workspaceId`, conservando `logicalId`, `headRev`, los checkpoints de cada scope y los adjuntos.
3. Importar en el destino y verificar conteos, integridad de referencias por `logicalId` y checksums de archivos.
4. Congelar escrituras por poco tiempo: `status: "migrating"` rechaza mutations con un `503 MIGRATING` reintentable, y los clientes local-first acumulan sus ediciones en el outbox.
5. Aplicar el delta final por scope: las filas de cada `scopeKey` con `seq` mayor que el `seq` de su snapshot. No existe una secuencia única de workspace; cada scope tiene la suya.
6. Cambiar de forma atómica `WorkspaceDeployment` en el control plane (`deploymentUrl`) e incrementar `routingEpoch`.
7. Los clientes reconectan al nuevo deployment, reproducen el outbox de forma idempotente (`operationId`) y retoman la sincronización incremental con el cursor de cada scope.
8. Conservar el snapshot del origen en solo lectura durante una ventana de rollback (p. ej. 7 días) y luego purgarlo de forma segura.

Descartado: migración activo-activo con doble escritura (riesgo de split-brain sin beneficio claro frente a un congelamiento corto, menor a 10 s, amortiguado por el outbox), y un deployment por cada cliente gratuito o starter (el costo mínimo hace inviables planes de $9–$29/mes). Fuera de alcance: migrar entre versiones mayores de schema incompatibles sin un paso previo de actualización.

## Política inicial de evaluación (hipótesis)

Costo atribuible $50/mes o 15% de recursos del pool, 25M calls, 250GB I/O o 500 activos: investigar. Priorizar si $100+, 25%, 100M calls, 500GB I/O, 2,000 activos o impacto recurrente. No son límites oficiales ni disparadores automáticos. Seguridad/compliance puede exigir aislamiento desde el inicio. Migrar cuando costo total y riesgo del destino sean mejores que el pool, o exista requisito contractual. Considerar capacidad pico, concurrencia, soporte y costo de migración amortizado. Medir durante ventanas sostenidas y acordar nuevo precio antes de mover.

No usar solo el conteo de usuarios como disparador: 50 agentes activos pueden consumir más que 1,000 humanos pasivos.
