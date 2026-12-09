# Metering y observabilidad

MVP: atribuir consumo por workspace/tenant, actor y tipo de operación. Medir calls, bytes leídos/escritos, almacenamiento, egress, compute, concurrencia, errores, latencia, sync backlog, agentes y costo directo. Distinguir medición estimada de factura reconciliada. No asumir métricas nativas exactas por tenant.

Diseño candidato: agregados por ventana temporal, muestreo para diagnóstico (no para facturación exacta sin validación), eventos idempotentes, reconciliación con proveedor, asignación documentada de costos compartidos. Evitar una escritura adicional por cada query: la fuente es Convex Log Streams (ver abajo). No registrar payloads sensibles. Definir retención y auditoría de facturas.

## Diseño planeado: metering sin escrituras extra (aún no construido)

Contexto: el pricing es por consumo con personas y agentes ilimitados, así que la atribución por workspace debe existir desde el MVP. Escribir una fila contador en Convex en cada query inflaría justo el costo que se quiere medir.

- **Fuente primaria (Managed / Pro):** Convex Log Streams hacia un webhook de ingesta liviano (o Axiom/ClickHouse en el control plane). Cada evento `function_execution` ya trae las métricas del proveedor: `database_io_read_bytes`, `database_io_write_bytes`, `execution_time_ms`, `action_memory_used_mb`, lecturas de archivos y egress de red.
- **Etiqueta de correlación:** dentro de cada función Convex se emite una sola línea de log estructurada y compacta, sin PII ni payloads, p. ej. `{ "_m": 1, "ws": workspaceId, "act": actorType, "op": opClass }`. No hay escrituras extra en la base. Con el modelo por scopes, el `scopeKey` no se registra: la atribución es por workspace, actor y clase de operación.
- **Agregador externo:** une la etiqueta con los campos de `function_execution` por `request_id`, acumula `UsageBucket` por hora o día y por workspace, y reconcilia cada mes contra la factura real de Convex. Separar siempre _telemetría viva estimada_ de _uso facturable reconciliado_.
- **Fallback sin Log Streams (self-hosted o Convex gratuito):** contadores en memoria con flush por lotes y por ventana de tiempo, nunca por query; sirven solo para visibilidad gruesa por workspace.
- **Gate de egress:** los Log Streams también cuestan egress. Medir bytes por evento y costo en el benchmark de Fase 0, mantener la etiqueta bajo 100 bytes y filtrar o agrupar en la ingesta. Reabrir el diseño si ese egress supera el 2% del gasto Convex atribuible al tenant, o si Convex publica etiquetas nativas de metering por tenant.
- **Descartado:** escribir registros de metering en tablas Convex en cada query (write amplification), y cortes duros de facturación en subsegundos a mitad de una mutation. Los límites de gasto y el throttling degradan con gracia (pausar webhooks y agentes no esenciales) y dejan siempre abiertas la lectura y la exportación completa.

Dashboard cliente: consumo, cuota, proyección, excedentes, alertas y presupuesto. Dashboard operador: MRR, COGS, margen por tenant, concentración de carga, recomendaciones de aislamiento. Alertas no equivalen a hard cap; diseñar throttling y degradación que preserven datos.

Benchmark: 100k issues sintéticos, varios tamaños de tenant, humanos y agentes concurrentes, live vs draft publish, remote queries vs incremental sync, bootstrap y reconexión. Medir llamadas, I/O, egress, compute, p50/p95/p99, errores y costo por 1k activos. Repetir con distribución realista de actividad y archivos. No extrapolar linealmente sin validar fanout y picos.
