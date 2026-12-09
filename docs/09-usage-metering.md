# Metering y observabilidad

MVP: atribuir consumo por workspace/tenant, actor y tipo de operación. Medir calls, bytes leídos/escritos, almacenamiento, egress, compute, concurrencia, errores, latencia, sync backlog, agentes y costo directo. Distinguir medición estimada de factura reconciliada. No asumir métricas nativas exactas por tenant.

Diseño candidato: agregados por ventana temporal, muestreo para diagnóstico (no para facturación exacta sin validación), eventos idempotentes, reconciliación con proveedor, asignación documentada de costos compartidos. Evitar una escritura adicional por cada query; evaluar logs/exports y overhead. No registrar payloads sensibles. Definir retención y auditoría de facturas.

Dashboard cliente: consumo, cuota, proyección, excedentes, alertas y presupuesto. Dashboard operador: MRR, COGS, margen por tenant, concentración de carga, recomendaciones de aislamiento. Alertas no equivalen a hard cap; diseñar throttling y degradación que preserven datos.

Benchmark: 100k issues sintéticos, varios tamaños de tenant, humanos y agentes concurrentes, live vs draft publish, remote queries vs incremental sync, bootstrap y reconexión. Medir llamadas, I/O, egress, compute, p50/p95/p99, errores y costo por 1k activos. Repetir con distribución realista de actividad y archivos. No extrapolar linealmente sin validar fanout y picos.
