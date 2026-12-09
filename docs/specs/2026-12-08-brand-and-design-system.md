# Identidad de Producto: Banco de Conceptos (Quechua + Técnicos) y Referencias de Design System

> Materia prima curada para que el creador invente el nombre definitivo y afine el design system en **StyleX** (cero neobrutalismo).

---

## 1. Banco de raíces y conceptos en Quechua (verificados en Quechua sureño)

Raíces auténticas para usar puras, combinar o estilizar en un nombre propio + binario CLI corto:

| Palabra / Raíz      | Significado real                                 | Conexión con el producto                            |
| ------------------- | ------------------------------------------------ | --------------------------------------------------- |
| **Khipu / Quipu**   | Nudo / sistema inca de cuerdas de registro       | Grafo versionado de issues, dependencias y estados  |
| **Chaski**          | Mensajero veloz de relevos (llevaba quipus)      | Sync instantáneo, outbox y despacho de agentes      |
| **Minka**           | Trabajo colectivo comunitario hacia un fin común | Humanos y agentes colaborando en el mismo workspace |
| **Ayni**            | Reciprocidad, apoyo mutuo balanceado             | Flujo humano ↔ agente con reglas claras             |
| **Qillqa / Killka** | Escritura, trazo, inscripción, documento         | Editor Obsidian + Notion + specs técnicas           |
| **Tampu / Tambo**   | Estación de relevo y provisión en el camino      | Capa de _Draft / Staging_ antes de publicar         |
| **Ñan**             | Camino, ruta, red vial (_Qhapaq Ñan_)            | Roadmap, milestones y flujo de trabajo              |
| **Chaka**           | Puente (especialmente puente tejido)             | Puente entre humanos y agentes / Bridge tenancy     |
| **Away**            | Tejer                                            | Composición de bloques, tickets y skills            |
| **Ch’uya**          | Claro, limpio, nítido, puro                      | UX sin ruido, claridad visual y foco                |
| **Unanchay**        | Marcar, señalar, simbolizar, diseñar             | Specs, señales, prioridades y criterios             |
| **Yachay**          | Conocimiento, saber, aprendizaje                 | Skills, playbooks, convenciones y memoria           |
| **Rikuy**           | Ver, observar, inspeccionar                      | Observabilidad, revisión de diffs y QA              |
| **Ruray**           | Hacer, crear, construir                          | Ejecución de tareas e implementación                |
| **Llank’ay**        | Trabajar, laborar                                | Gestor de trabajo diario                            |
| **Taqi**            | Depósito, almacén ordenado (_Simi Taqi_)         | Knowledge base / local store estructurado           |
| **Suyu**            | Región, territorio, ámbito                       | Workspaces y aislamiento por proyecto               |
| **Kallpa**          | Fuerza, energía, impulso                         | Motor de velocidad y ejecución                      |
| **Tiyachiy**        | Poner en orden, acomodar                         | Triage, backlog y ordenamiento                      |
| **K’aytu**          | Hilo, hebra                                      | Hilos de trabajo, comentarios y trazabilidad        |

### Ideas de cómo mezclar/derivar (semillas, no finales)

- Raíz corta limpia: `chaski`, `tampu`, `killka`, `chuya`, `minka`, `taqi`, `kaitu`, `suyu`, `chaka`.
- Combinaciones cortas (2 sílabas): `khipu + ñan`, `killka + lab`, `chuya + ui`, `minka + os`, `tampu + io`.

---

## 2. Referencias web reales del estilo _"Warm Minimalist Technical"_ (Papel Técnico & Tinta)

Apps y sitios reales que puedes abrir hoy para ver exactamente cómo se ve esta estética (precisión de ingeniería + calidez humana, **cero neobrutalismo** y **cero clones dark-purple genéricos**):

| Referencia                       | URL                                        | Qué estudiar específicamente                                                                                          |
| -------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| **Linear**                       | https://linear.app                         | Densidad de información, shortcuts (`⌘K`), micro-animaciones con física limpia, jerarquía sin clutter.                |
| **iA Writer**                    | https://ia.net/writer                      | Tipografía editorial impecable, foco absoluto al escribir Markdown, modo claro tipo papel cálido sin cansar la vista. |
| **Craft**                        | https://www.craft.do                       | Bloques limpios tipo Notion pero con acabado táctil, bordes finos, cards estructurados y gran sensación de calidad.   |
| **Plain**                        | https://www.plain.com                      | Estética ultra-técnica enfocada en velocidad de soporte/tickets con tipografía precisa y neutros muy sobrios.         |
| **Amie**                         | https://amie.so                            | Cómo inyectar calidez sutil y micro-interacciones suaves a una herramienta de productividad sin volverla ruidosa.     |
| **Height (archivo/referencias)** | https://height.app                         | Fusión de gestión de proyectos técnica + estética limpia y fluida.                                                    |
| **Zed / Raycast**                | https://zed.dev · https://www.raycast.com  | Estética monocroma rápida de herramientas para desarrolladores (contraste fino de bordes 1px, cero bloat visual).     |
| **StyleX UI / Base UI**          | https://stylexui.dev · https://base-ui.com | Implementación técnica real de componentes accesibles con **StyleX + Base UI** (sin mezclar Tailwind).                |

## 3. Principios visuales concretos para nuestra app (en StyleX)

- **Dualidad visual Live vs. Draft (Confluence):**
  - **Publicado (Live):** superficie nítida, borde sólido `1px`, tinta limpia.
  - **Borrador privado (Draft / Agente):** capa visual de "papel calco" (`1px dashed`, tinte blueprint/ámbar sutil y badge `Private Draft`). En cualquier screenshot se entiende al instante la diferencia.
- **Paleta cálida, nunca `#000` ni `#FFF` crudos:**
  - Light mode de primer nivel (papel técnico `#FAF9F6` / `#FFFFFF` con grafito cálido) + Dark mode tinta/piedra cálida (`#111110` / `#181817`).
- **Tipografía:** Sans geométrica (`Inter` / `Geist`) + Monospace tabular (`JetBrains Mono` / `Geist Mono`) para IDs (`NIW-142`), `headRev`, diffs, leases y costos.
- **Editor híbrido Obsidian + Linear + Notion (sin databases complejas):** Markdown fluido inline, slash commands `/`, bloques reordenables (callouts, checklists, código, links `[[ID]]`) y estilos personalizables por bloque.

---

## 4. Banco Arquitectónico Peruano — Inspiración _Piedra de los 12 Ángulos_ & _Machu Picchu_

> Metáfora central: **sillería inca sin mortero** — bloques que encajan con precisión submilimétrica (ni una hoja de papel pasa entre ellos), sobriedad atemporal y maravilla de ingeniería. Verificado en Quechua (Cusco & Áncash), Aymara, Shipibo-Konibo, Mochica y Asháninka.

### Raíces reales por idioma peruano

| Raíz                    | Lengua peruana           | Significado arquitectónico real                                                     |
| ----------------------- | ------------------------ | ----------------------------------------------------------------------------------- |
| **Pirqa** (_Pirka_)     | Quechua / Aymara         | Muro de piedra seca (encaje exacto sin mortero, técnica de Machu Picchu)            |
| **Rumi**                | Quechua / Aymara         | Piedra, bloque sólido                                                               |
| **Hatun Rumiyoc**       | Quechua (Cusco)          | _"El lugar de la gran piedra"_ (calle/muro de la Piedra de los 12 Ángulos)          |
| **K'uchu**              | Quechua / Aymara         | Ángulo, esquina, vértice                                                            |
| **Tinku / Tinkuchiy**   | Quechua (Cusco / Áncash) | Convergencia exacta; **hacer encajar bloques de piedra con precisión**              |
| **K'uskyaq / Kuska**    | Quechua (Áncash / Sur)   | El que mide/encaja con precisión matemática; _kuska_ = alineado, junto              |
| **Kamayuq**             | Quechua                  | Maestro especialista / arquitecto artesano (_Rumi kamayuq_ = maestro cantero)       |
| **Qollana**             | Quechua / Aymara         | Arquitecto principal, maestro director de obra                                      |
| **Kancha**              | Quechua                  | Recinto geométrico estructurado (unidad arquitectónica inca = _workspace_)          |
| **Saywa**               | Quechua                  | Hito / pilar de alineación precisa                                                  |
| **Tseqay**              | Quechua (Áncash)         | Tallar, muescar piedra con precisión                                                |
| **Taypi / Qala (Kala)** | Aymara                   | _Taypi_ = centro/punto de encuentro; _Qala_ = piedra (_Taypikala_ = piedra central) |
| **Kené**                | Shipibo-Konibo           | Sistema geométrico sagrado de orden, simetría y caminos interconectados             |
| **Pong**                | Mochica (costa norte)    | Piedra / roca                                                                       |
| **Jaino**               | Shipibo-Konibo           | Unir, encajar piezas                                                                |

### Candidatos estilizados, abreviaciones y remixes (listos para marca + CLI)

| Nombre                  | Origen / Fórmula                                 | CLI              | Por qué funciona con nuestro Design System                                                  |
| ----------------------- | ------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------- |
| **Kené** (`Kene`)       | Shipibo-Konibo (_geometría de orden_)            | `kene`           | Ultra-limpio, 4 letras, evocador del design system geométrico y caminos de bloques/agentes. |
| **Rumik**               | _Rumi_ (piedra) + _K'uchu_ (ángulo)              | `rumik`          | Literalmente **"piedra de ángulos"**; suena moderno, técnico, corto y 100% original.        |
| **Pirka** / **Pirq**    | _Pirqa_ (muro sin mortero)                       | `pirq` / `pirka` | Representa bloques que encajan sin pegamento ni bloat (`zero-mortar architecture`).         |
| **Tinku** / **Tink**    | _Tinkuchiy_ (encajar bloques con precisión)      | `tink` / `tinku` | Encaje exacto entre humanos, specs y agentes; corto y memorable.                            |
| **Kuska**               | _K'uskyaq_ / _Kuska_ (medición exacta, alineado) | `kuska`          | Pronunciable en todo el mundo, evoca alineación y precisión matemática.                     |
| **Taypi**               | Aymara (_centro de encuentro_)                   | `taypi`          | El punto central donde convergen ideas, specs, agentes y código.                            |
| **Kala**                | Aymara _Qala_ (_piedra_) / _Taypikala_           | `kala`           | Minimalista, 4 letras, elegancia arquitectónica pura.                                       |
| **Kamay** / **Kamak**   | _Kamayuq_ (_maestro constructor_)                | `kamay`          | Evoca maestría artesanal (craft) + ejecución de agentes.                                    |
| **Rumio** / **Rumiyoc** | _Hatun Rumiyoc_ (12 Ángulos)                     | `rumio`          | Tributo directo al muro de la Piedra de los 12 Ángulos en versión moderna.                  |
| **Kancha**              | Quechua (_recinto geométrico_)                   | `kancha`         | Literalmente el _workspace_ arquitectónico inca (y coloquial/cercano en Perú/LatAm).        |

### Kit LEGO de prefijos y sufijos andinos (para crear tu propio nombre)

- **Sufijos Quechua reales:**
  - **`-yuq` / `-yoq`** = _"el que posee / contiene"_ (ej. _Rumiyoq_, _Kuchuyoq_)
  - **`-q` / `-k`** = _"el que ejecuta / agente"_ (ej. _Kuskyaq_, _Rumik_, _Kamak_, _Pirqak_)
  - **`-cha`** = _"dar forma / ordenar / hacer"_ (ej. _Kuchucha_, _Kuskacha_)
  - **`-ri`** = _"iniciar / empezar con precisión"_ (ej. _Tinkuri_, _Kamari_)
- **Idea de isotipo (logo):** Un **polígono minimalista de 12 ángulos** o **dos bloques oscuros mate encajando por una junta hairline de `1px` sin espacio** — 100% coherente con _Warm Obsidian_ + _Drafting Precision_.
