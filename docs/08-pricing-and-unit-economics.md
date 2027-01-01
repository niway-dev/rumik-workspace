# Pricing y unit economics

Decisión: no cobrar por seats. El núcleo es open source bajo licencia AGPL-3.0 (ver `LICENSE`), que permite uso comercial y obliga a ofrecer el código a los usuarios de una versión modificada; el CLI, el MCP y el SDK son MIT; se cobran servicios (managed cloud, managed BYOC) y un pack enterprise opcional fuera del núcleo, sin prohibir el uso empresarial del núcleo.

Propuestas no aprobadas: Community $0 + infraestructura propia; managed shared $9/$29/$99 base + consumo; enterprise flat-rate por organización; managed BYOC $149/mes de ejemplo + factura directa del proveedor; setup/migración y SLA cotizables. No publicar precios antes de medir.

Terminología: UBP (usage-based pricing), PAYG, metered billing, flat-rate, cost-plus, hybrid pricing, BYOC, open core, COGS, ARPA, gross margin. Cobro por consumo no implica trasladar literalmente cada métrica interna: elegir unidades comprensibles, cuotas, alertas y excedentes. Spending limits con política de degradación segura; no perder datos ni bloquear exportación.

## Modelo histórico de Convex (revalidar https://www.convex.dev/pricing)

Professional $25/dev de infraestructura, 25M calls incluidas, $2/M extra; DB I/O 50GB + $0.20/GB; DB storage 50GB + $0.20/GB; files 100GB + $0.03/GB; egress 50GB + $0.12/GB. Starter histórico: 1M calls, $2.20/M extra, DB storage 0.5GB, I/O 1GB, files 1GB, egress 1GB. Confirmar si excedentes están permitidos y cómo se agregan cuotas por cuenta/deployment. Compute, búsqueda y otros recursos aparte. No confundir developer seats con usuarios finales.

Fórmula parcial Pro: 25*d + 2*max(0,calls/1e6-25) + .2*max(0,io-50) + .2*max(0,db-50) + .03*max(0,files-100) + .12*max(0,egress-50). Unidades GB y USD/mes; supuesto de una cuota compartida. Verificar facturación real.

| 1,000 activos × 22 días | Ligero | Normal | Intensivo | Agentes intensivos |
| ----------------------- | -----: | -----: | --------: | -----------------: |
| Calls/persona/día       |    100 |    500 |      2000 |               5000 |
| Calls M                 |    2.2 |     11 |        44 |                110 |
| I/O GB                  |     50 |    200 |       500 |               2000 |
| DB GB                   |      5 |     10 |        25 |                 50 |
| Files GB                |     50 |    100 |       200 |                500 |
| Egress GB               |     20 |    100 |       300 |               1000 |
| Costo parcial USD       |     25 |     61 |       186 |                711 |

Estos valores son escenarios sintéticos, no benchmarks; 1TB=1000GB en este cálculo. Excluyen auth, compute, búsqueda, email, backups adicionales, hosting frontend, soporte y pagos. 100k usuarios no implica $108 de Convex: depende de actividad, bytes y fanout.

COGS = infraestructura atribuida + servicios + soporte directo + pagos y operación directa. Margen = (ingreso-COGS)/ingreso. Precio mínimo para margen m = COGS/(1-m). Objetivo propuesto 70–80%, no garantía. Ejemplo $61 infra + $15 otros + $25 soporte = $101 COGS; a $199 margen 49.25%, a $404 margen 75%. BYOC $61 + $149 fee = $210 total cliente; nuestro ingreso es $149, no $210. Comparar con $6,000 de Plane Pro da $69,480 ahorro anual hipotético, no equivalencia funcional.

No usar umbral de usuarios como sustituto de rentabilidad. Repricing transparente, límites y migración voluntaria/contractual. Evaluar soporte de empresa grande: $149 puede ser insuficiente.
