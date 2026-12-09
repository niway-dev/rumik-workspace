# 03 — Economía, Pricing, Multi-tenancy y Usage Metering

> Hipótesis de costos de infraestructura en Convex, estrategia de multi-tenancy (Bridge Model), unit economics, modelos comerciales y observabilidad de consumo desde el MVP.

## 1. Costos estimados para una empresa de 1,000 usuarios

### Referencia de ingresos SaaS por seat (1,000 seats)

- **Plane Business ($13/seat):** $13,000 / mes
- **Plane Pro ($6/seat):** $6,000 / mes
- **SaaS económico ($4/seat):** $4,000 / mes

### Escenarios hipotéticos de consumo en Convex

Referencia base: **Convex Professional** ($25/mes para 1 desarrollador) incluye 25M function calls, 50 GB database I/O, 50 GB database storage y 100 GB file storage.

Escenarios para **1,000 usuarios activos durante 22 días al mes**:

| Consumo                   | Ligero  | Normal  | Intensivo | Agentes intensivos |
| ------------------------- | ------- | ------- | --------- | ------------------ |
| Calls / usuario / día     | 100     | 500     | 2,000     | 5,000              |
| Calls mensuales           | 2.2M    | 11M     | 44M       | 110M               |
| Database I/O              | 50 GB   | 200 GB  | 500 GB    | 2 TB               |
| Database storage          | 5 GB    | 10 GB   | 25 GB     | 50 GB              |
| File storage              | 50 GB   | 100 GB  | 200 GB    | 500 GB             |
| Egress                    | 20 GB   | 100 GB  | 300 GB    | 1 TB               |
| **Costo estimado Convex** | **$25** | **$61** | **$186**  | **$711**           |

> **Advertencia:** Son escenarios de carga, no benchmarks. No incluyen autenticación externa, emails, soporte, procesamiento de pagos, action compute ni búsqueda avanzada. Tampoco comparan productos equivalentes frente a los precios comerciales de Plane.

## 2. Multi-tenancy: Bridge Model y thresholds de migración

### Los tres modelos SaaS

1. **Pool Model (Shared infrastructure):** todos los clientes pequeños comparten Convex con aislamiento lógico mediante `tenantId`.
2. **Bridge Model (Hybrid infrastructure):** clientes pequeños en Convex compartido; clientes grandes pasan a su propio deployment. _(Modelo elegido.)_
3. **Silo Model (Isolated infrastructure):** cada cliente tiene su propia instancia lógica / cuenta de infraestructura.

### Criterio de migración

No migrar únicamente por número de usuarios: una empresa de 100 usuarios con 50 agentes autónomos puede consumir más que una de 2,000 empleados. La migración se decide por **consumo, aislamiento y rentabilidad**.

### Thresholds iniciales (hipótesis internas)

| Indicador                          | Evaluar migración | Priorizar migración |
| ---------------------------------- | ----------------- | ------------------- |
| Costo mensual atribuible           | $50               | $100+               |
| Porcentaje de recursos compartidos | 15%               | 25%                 |
| Function calls mensuales           | 25M               | 100M                |
| Database I/O mensual               | 250 GB            | 500 GB              |
| Usuarios activos                   | 500               | 2,000               |
| Requisitos de aislamiento          | Solicitado        | Obligatorio         |
| Impacto en otros clientes          | Ocasional         | Recurrente          |

### Límites técnicos de Convex a vigilar

- **Convex Professional (clase S256):** 10,000 sesiones concurrentes, 256 queries concurrentes, 512 actions concurrentes.
- **Convex Enterprise:** deployments dedicados de alta escala desde $2,500/mes.

### Distinción de niveles de aislamiento

- **Isolated deployment:** un deployment de Convex exclusivo para un cliente. _(Interesa inicialmente.)_
- **Customer-owned deployment:** una instancia dentro de la cuenta del cliente. _(Interesa inicialmente.)_
- **Dedicated infrastructure:** infraestructura físicamente dedicada (puede requerir plan Enterprise). _(No necesaria por defecto para cada cliente.)_

## 3. Unit Economics y objetivo comercial

| Métrica            | Significado                               |
| ------------------ | ----------------------------------------- |
| **COGS**           | Costo directo de proporcionar el servicio |
| **Gross margin**   | Margen bruto después de costos directos   |
| **ARPA**           | Ingreso promedio por cuenta               |
| **Unit economics** | Rentabilidad individual de cada cliente   |

Fórmula de precio mínimo según margen objetivo:

$$\text{Precio} = \frac{\text{Costo directo}}{1 - \text{Margen objetivo}}$$

_(Ejemplo: para 75% de margen bruto se cobra 4× el costo directo. Con $101/mes de costo directo para 1,000 usuarios —$0.101/usuario— el precio objetivo para 75% es $404/mes; a $199/mes daría $98 de beneficio bruto / 49.2% de margen, ahorrando $69,612/año frente a Plane Pro a $6,000/mes. No incluye costos fijos de desarrollo, marketing ni impuestos.)_

**Objetivo comercial inicial:** mantener un **margen bruto del 70–80%** en el cloud compartido y ofrecer infraestructura pagada directamente por el cliente cuando su consumo o requisitos de aislamiento lo justifiquen.

## 4. Propuesta de pricing (dos modelos)

### Modelo A — Managed SaaS

Para clientes pequeños y medianos que no quieren gestionar Convex. Todos los planes con **usuarios y agentes ilimitados**, sujetos a cuota de recursos, políticas de uso y excedentes por consumo (evita cuentas no rentables).

| Plan          | Precio hipotético | Recursos                             |
| ------------- | ----------------- | ------------------------------------ |
| Community     | $0                | Infraestructura propia (self-hosted) |
| Cloud Starter | $9/mes            | Cuota pequeña incluida               |
| Cloud Growth  | $29/mes           | Mayor capacidad incluida             |
| Cloud Scale   | $99/mes           | Consumo elevado                      |
| Cloud Custom  | Variable          | Consumo negociado                    |

### Modelo B — Managed BYOC (Bring Your Own Cloud)

Para empresas que necesitan instancia propia: el cliente paga directamente a Convex y Niway cobra un fee de administración (deployments, upgrades, monitoreo y soporte).

**Ejemplo ilustrativo (1,000 usuarios, escenario normal):**

- Convex (pagado directo al proveedor): **$61/mes**
- Niway Management: **$149/mes** _(debe validarse contra costo real de administración y soporte)_
- **Total cliente:** **$210/mes** vs. Plane Pro **$6,000/mes** (ahorro anual de **$69,480**).

**Ventaja clave:** elimina el riesgo financiero de absorber picos de consumo del cliente (si Convex sube de $61 a $800, lo paga el cliente directamente).

## 5. Usage Metering como feature del MVP

Registrar consumo por tenant debe formar parte del **MVP**, no posponerse para después.

- **Infrastructure Observatory (dashboard interno):** MRR total, direct costs, gross profit, gross margin y desglose por tenant (miembros, costo atribuible, revenue, margen y alertas como _"Review pricing or isolated deployment"_).
- **Reto técnico:** Convex factura a nivel de deployment y no atribuye automáticamente todos los costos por tenant en un deployment compartido.
- **Restricción de diseño:** construir metering propio y reconciliarlo contra la factura real, **evitando** hacer una escritura en BD por cada query solo para medir (o el sistema de metering inflaría los propios costos de Convex).

## 6. Validación temprana (Dogfooding en Niway)

Los precios, thresholds y consumos actuales son hipótesis. Antes de comprometer cifras comerciales hay que validar:

1. Atribución real de costos por tenant.
2. Consumo real de las queries reactivas con tráfico local-first.
3. Tiempo y costo operativo de administrar cada cliente.

**Plan de validación:** usar el producto internamente en **Niway**, conectarlo a **Agent Runner** y **Wachiman**, medir el consumo real de un desarrollador usando agentes de forma intensiva y usar esas métricas como primera referencia comercial.
