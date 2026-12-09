# Hosting, tenancy y migraciones

Modalidades: local-only (objetivo), BYOC Convex, self-hosted, managed shared, managed isolated y customer-owned managed. Bridge model: pool de clientes pequeños y deployments aislados para grandes. Deployment aislado lógico no equivale a hardware dedicado. No prometer infraestructura dedicada física sin validar proveedor.

Control plane registra workspaceId, deploymentUrl, hostingMode, schemaVersion, routingEpoch. Credenciales y permisos de provisioning mínimos. BYOC: investigar OAuth/Platform APIs, creación de proyectos, deploy, auth y revocación; validar condiciones comerciales y límites. Cliente paga su cuenta directamente. Self-hosted debe tener camino documentado sin Niway.

## Migración propuesta

Provisionar destino, desplegar schema compatible, snapshot por tenant, copiar datos/archivos e historial, validar conteos y relaciones, aplicar delta o congelar escrituras durante cutover, cambiar routing epoch, reconectar clientes, deduplicar outbox, verificar y conservar rollback temporal. No permitir dos autoridades de escritura sin protocolo explícito. IDs lógicos y checkpoints portables. Definir RPO/RTO y pruebas de restore. No asumir que export/import nativo preserva IDs o filtra tenants automáticamente.

## Política inicial de evaluación (hipótesis)

Costo atribuible $50/mes o 15% de recursos del pool, 25M calls, 250GB I/O o 500 activos: investigar. Priorizar si $100+, 25%, 100M calls, 500GB I/O, 2,000 activos o impacto recurrente. No son límites oficiales ni disparadores automáticos. Seguridad/compliance puede exigir aislamiento desde el inicio. Migrar cuando costo total y riesgo del destino sean mejores que el pool, o exista requisito contractual. Considerar capacidad pico, concurrencia, soporte y costo de migración amortizado. Medir durante ventanas sostenidas y acordar nuevo precio antes de mover.
