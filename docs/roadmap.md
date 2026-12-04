# Roadmap

> Bugs conocidos y pendientes. Última actualización: 2026-12-03.

## Bugs conocidos (priorizados)

### P1 — ~~Parser de notas asignaba fechas al cine equivocado~~ ✅ resuelto 2026-11-07

- ~~`buildBlocks` (`scripts/services/list/list-note-parser.ts`) asumía el orden "cine → fechas", pero TODAS las notas de la lista son "fecha → cine" (`<p>6/11 a las 15:00 hs</p><p>Cine X (dirección)<br>Entrada</p>`). Al encontrar una segunda línea de horario después de un bloque con cine, la asignaba al cine anterior: el cine siguiente quedaba sin funciones y el primero acumulaba fechas ajenas (caso Paris, Texas: "Casa de la Provincia de Buenos Aires" tenía 6/11 **y** 15/11, y el 15/11 también aparecía en Cine Teatro York → horario duplicado en el modal).~~
- **Solución**: una línea de horario que aparece después de un bloque con cine inicia un bloque nuevo (`UNKNOWN`) que se asigna al próximo cine; los bloques `Unknown` sin cine se descartan. Además `isValidCinemaMatch` rechaza descripciones tipo "Entrada gratuita (35 mm)" que se tomaban como cine.
- **Validado** contra las 4 páginas reales de la lista (306 films): 0 bloques vacíos, 0 nombres espurios, 0 películas perdieron fechas, total de datetimes 545 → 567 (+22 que antes se descartaban).
- **Pendiente**: las 21 películas restantes afectadas se auto-corrigieron solo en el dato de Paris, Texas (fix manual en DB); la próxima corrida del cron semanal re-scrapea y completa el resto.
- **Limitación conocida**: los rangos "Del X al Y" con varias horas en el mismo bloque (ej. 18:50 y 15:30 con exclusiones distintas) usan solo la primera hora — preexistente, anotado.
- **Estado**: cerrado.

### P1 — ~~Horarios duplicados en el modal (película vista + director seguido)~~ ✅ resuelto 2026-11-07

- ~~`ScreeningsService.fetchScreeningTimesForUser` (`src/lib/services/screenings.service.ts`) trae el mismo `screening_time` dos veces cuando la película está vista **y** su director es seguido: ambas ramas del query devuelven la fila. `groupScreeningTimes` la pusheaba duplicada → el modal mostraba la función repetida (caso Paris, Texas).~~
- **Solución**: dedupe por `time.id` con un `Set` (`seenTimeIds`) dentro de `groupScreeningTimes`. Solo afectaba a `/dashboard` (query personalizada), no a `/screenings`.
- **Estado**: cerrado.

### P1 — ~~Contador de películas inflado en /cinemas~~ ✅ resuelto 2026-10-11

- ~~El contador de películas por cine en `/cinemas` usaba `.filter("screening_times.screening_datetime", "gte", now)` SIN `!inner` en el select: traía TODAS las screenings (971, incluidas ~629 viejas sin funciones futuras) y el conteo de películas únicas quedaba inflado (Alianza Francesa mostraba 3 pero su detalle decía "no hay funciones").~~
- **Solución**: `select("cinema_id, movie_id, screening_times!inner(screening_datetime)")` + `.gte("screening_times.screening_datetime", now)` — el `!inner` hace inner join y solo cuenta cines/películas con funciones futuras (mismo criterio que `/api/screenings/all`). Verificado contra DB: 342 screenings, Alianza Francesa = 5 películas.
- **Estado**: cerrado.

### P1 — ~~Funciones duplicadas por cada corrida de scrape-list~~ ✅ resuelto 2026-10-10

- ~~La dedupe de `POST /api/list/batch` usaba `(movie_id, cinema_id, screening_time_text)` como clave exacta. Como @lamateroric edita la lista constantemente (agrega/quita funciones semana a semana), el texto cambiaba y cada corrida INSERTaba una función nueva (113 grupos duplicados, 248 screenings de más).~~
- **Solución**: la función ahora se identifica por `(movie_id, cinema_id)`. `processEntry` actualiza la función existente si solapa con las fechas nuevas o si la más reciente venció; si no solapa y tiene fechas futuras, inserta aparte (función nueva real del mismo cine). Al actualizar absorbe el resto del grupo migrando fechas futuras únicas y borra los duplicados. **Limpieza histórica ejecutada 2026-10-10**: 1219 → 971 screenings, 0 grupos con repeticiones.
- **Estado**: cerrado (validar la próxima corrida del cron que el conteo `updated` > 0 y que no vuelvan a crecer).

### P2 — Links de unsubscribe inexistentes

- `email.service.ts` y `template.builder.ts` arman `/unsubscribe?token=...` pero la ruta no existe. Crear la ruta (con token por usuario) o sacar el link.
- Estado: pendiente.

### P2 — Emails salen del dominio de prueba de Resend

- `from: "onboarding@resend.dev"` no entrega en producción. Para no pagar: verificar un dominio propio en Resend (plan free: 100 emails/día, 3000/mes — sobra para uso personal). Vercel: el subdominio `.vercel.app` no se puede verificar en Resend; se necesita un dominio propio.
- Estado: pendiente (requiere dominio propio; postergado por el usuario).

### P2 — `/api/screenings/featured` no es "top"

- Filtro de fecha y order por rating comentados (`src/app/api/screenings/featured/route.ts`). Devuelve 6 screenings en orden físico, incluyendo funciones pasadas y screenings sin `screening_times`.
- **Decisión**: quedó a medias; retomar con orden determinista + filtro de fecha + `screening_times` no vacíos.
- Estado: pendiente (pateado por el usuario).

### P2 — "Directores favoritos" no existe

- ~~`user_directors` se genera con "vio 1 película → lo sigue" en `movies/batch`.~~
- **Implementado (2026-08-16)**: algoritmo fase 1 con umbrales en `movies/batch` + endpoint `POST /api/directors/recalculate` (respeta overrides manual) + columna `source` en `user_directors`. Ver "Cambios recientes".
- **Simplificado (2026-08-22)**: estados reducidos a `auto` | `manual` (eliminado `muted`). UI muestra solo "Seguido" y "Visto".
- **Pendiente en prod**: correr la migración SQL (columna `source`), re-subir los CSVs (para persistir ratings con el fix), y correr el recalculate.

### P2 — Duplicados históricos de películas por re-importación

- `saveMoviesAction` comparaba por `title + year + url`; como Letterboxd exporta la misma peli con URL canónica (`/film/slug/`) o corta (`boxd.it/xxxx`), cada re-importación creaba una fila nueva en `movies` y movía `user_movies` a esa fila. Hay grupos duplicados (mismo título+año) con datos repartidos entre las dos filas.
- **Fix (2026-11-18)**: la importación ahora busca por `title + year` y elige la fila más completa (director/poster). Evita duplicados nuevos.
- **Cleanup (2026-11-18)**: merge global ejecutado sobre 156 grupos (misma película con URL canónica + `boxd.it`). Se eligió como survivor la fila con `screenings`/slug, se repuntaron 278 `user_movies`, se copió metadata faltante (duración, rating, director, poster) y se borraron 156 filas sobrantes. `POST /api/directors/recalculate` dio 18 altas y 7 bajas. No quedan duplicados (`title+year`) en `movies`.
- Estado: cerrado.

### P3 — Bugs menores

- `count-pending` no valida Bearer y su filtro no coincide con `/api/movies/pending`. **Verificado 2026-09-12**: `/api/directors/pending` responde 200 OK con 84 pendientes; un fallo del action fue transitorio (500 "Database error" en Vercel, no reproducible ni con anon ni service key). Idea: retry con backoff en `getPendingDirectors` de `scrape-directors.ts` para tolerar 5xx transitorios de Vercel/Supabase.
- Filtros client-side del dashboard no filtran la grilla (solo el mensaje de "sin resultados"). ⚠️ Arreglado en `/directors` (2026-08-16: buscador + filtros por estado en `DirectorsGrid`); revisar si `/dashboard` tiene el mismo problema.
- `addToCalendar` (`src/components/screenings/card.tsx`) usa `new Date()` en vez del horario de la función.
- `email.service.ts` parsea `screening.screening_time_text` con `new Date()` → "Invalid Date" en el texto plano; `notification.service.ts` ordena por `screening.screening_time` (propiedad inexistente).
- ~~Workflows de scrape hacen `npm install` suelto (axios, cheerio...)~~ → arreglado 2026-08-16: los 3 workflows usan `pnpm install` con lockfile + `pnpm/action-setup@v4`.
- ~~`rating: isNaN(...) ? undefined : undefined` en `letterboxd.ts`~~ → arreglado 2026-08-16: el rating del CSV se persiste en `user_movies` (el upsert actualiza ratings al re-subir).

## Infraestructura

### Lint roto (errores preexistentes)

- `pnpm lint` falla con 11 errores `@typescript-eslint/no-explicit-any` en `scripts/send-notifications.ts`, `scripts/services/email.service.ts`, `scripts/services/notification.service.ts` y 1 `no-empty-object-type` en `scripts/services/screenings/lumiton.scraper.ts`. Preexistentes al 2026-08-16; tipar con `unknown` + narrowing o casts explícitos.
- Estado: pendiente.

### Sin CI de verificación

- No hay tests ni workflow de lint/build en PRs. Mínimo viable: agregar `pnpm lint` + `pnpm type-check` a un workflow de PR.
- Estado: pendiente.

## Mejoras pendientes (ideas de producto)

- Integración con Google Calendar (ver `addToCalendar` roto como base).
- Códigos QR para funciones.
- Soporte para más ciudades.
- Terminar scrapers de cines (Sala Lugones, CCK, Gaumont, Lorca, Cosmos, Sigilio).
- Tests (vitest para servicios y scrapers).
- Personalización de ventana temporal para notificaciones (próximas x horas/días).
- Tablas en listados (referencia: justinmind data table).
- En vez de scrapear, obtener datos del JSON de Letterboxd (`https://letterboxd.com/film/<slug>/json/`). ⚠️ **Probado y descartado el 2026-08-16**: Cloudflare responde 403 al fingerprint TLS de Node (axios y fetch); solo curl/browsers pasan. Si se retoma, requeriría browser real (Playwright) o proxy — ver "Cambios recientes".

## Cambios recientes

### 2026-12-03 — Skip de scrape-list si la lista no cambió + tema en mobile

- **Skip por lista sin cambios**: `scrape-list.ts` lee el timestamp "Updated" de la página raíz de la lista vía Firecrawl (`<span class="updated"><time datetime="...">`) y lo compara con `scrape_runs.source_updated_at` de la última corrida exitosa. Si no cambió, termina sin paginar ni gastar créditos extra; si no hay estado o no se puede leer, hace la corrida completa (fail-open). El valor se guarda al cerrar la corrida con éxito, salvo que el parser haya devuelto 0 entries (para no skipearla para siempre ante un cambio de layout). `scrape_runs` gana la columna `source_updated_at` (`db/migrations/007-scrape-runs-source-updated-at.sql`, **pendiente de aplicar en prod**).
- **Toggle de tema en mobile**: `SiteHeader` ya no oculta `ThemeToggle` en pantallas chicas (`hidden sm:flex` → visible siempre); el grupo de acciones del header usa `shrink-0` para no comprimirse.
- **Workflow**: `scrape-letterboxd-list.yml` mantiene el cron cada 3 días; el skip evita el trabajo cuando no hay novedades.

### 2026-11-18 — Fix del pipeline de directores bloqueado por Cloudflare + dedupe de importaciones

- **Diagnóstico**: las corridas de `scrape:movie-directors` venían terminando en ~25s sin progreso desde el 2026-10-31 (antes tardaban 2-8 min). El fetch directo de la film page de Letterboxd recibe 403 de Cloudflare desde IPs de datacenter (GitHub Actions); `scrapeMovieData` no tenía fallback, así que las 50 pelis del lote quedaban pendientes y el detector de stuck-loop cortaba la corrida. El CSI ya usaba Firecrawl, pero la film page no.
- **Fix scraper**: `LetterboxdScraperService.scrapeMovieData` intenta axios directo y, si no obtiene director, reintenta vía Firecrawl (`formats: ["rawHtml"]`, que conserva JSON-LD y meta tags). Parsea director, año, rating, poster, background y `watches` desde el HTML + metadata. `batch-processor` usa el `movieSlug` resuelto siguiendo el redirect de `boxd.it` y evita la llamada al CSI cuando la film page ya trae "Watched by X members".
- **Cola de pendientes**: `/api/movies/pending` ahora ordena por `created_at DESC`; una importación reciente se procesa en la próxima corrida en vez de quedar detrás de meses de backlog.
- **Importación**: `saveMoviesAction` busca por `title + year` (no por URL) y, si hay duplicados, elige la fila con director/poster. Evita crear una peli nueva cuando Letterboxd cambia entre URL canónica y corta.
- **Banner de /directors**: `getDirectors` excluye cortometrajes (`is_short`) del conteo de pendientes y los trata como resueltos en "últimas importaciones"; antes un corto sin director quedaba como pendiente eterno.
- **Datos corregidos**: se procesaron a mano los 12 pendientes del último import del usuario (11 con director+poster+watches; "Palestinian Women" quedó marcada como corto). Los 6 pendientes restantes del usuario son todos cortos, así que el banner queda en 0 al deployar el filtro.
- **Duplicados globales eliminados**: 156 grupos `title+year` unificados (278 `user_movies` repuntadas, 156 filas borradas, recalculate 18/7). La biblioteca del usuario quedó en 438 películas, 0 duplicados, 0 pendientes no-cortos.
- **Workflow eliminado**: `.github/workflows/scrape-backgrounds.yml`; el backfill de fondos queda solo como script manual (`pnpm scrape:backgrounds`).
- **Clarificación de UI**: la grilla de `/directors` ahora muestra el badge ámbar **“Visto”** para directores detectados en películas vistas que no son seguidos (antes solo se veía en tabla/modal). El subtítulo de `/dashboard` dice ahora “directores favoritos y películas que ya viste”, porque `getPersonalizedScreenings` incluye ambos criterios por diseño.

### 2026-11-16 — Acciones globales en el header, paginación de directores y orden de funciones

- **`Actualizar Datos` + icono de ayuda movidos al header del dashboard** (`SiteHeader`): antes solo existían en el toolbar de `/directors`. Ahora están siempre visibles junto al toggle de tema para usuarios con sesión, sin depender de la ruta. `UploadDialog` se movió a `src/components/directors/upload-dialog.tsx` (ya no es exclusivo de la ruta) y el tooltip de `ScrapingInfo` se generalizó para explicar la importación, no solo los estados de directores. Sin sesión no se muestran (la importación requiere login) y el sidebar sigue mostrando "Iniciar sesión".
- **Botón "GitHub" eliminado del header**: el acceso a GitHub queda solo en el menú de Contacto del sidebar (`NavSecondary`).
- **`/directors`: columna `#` en la vista tabla** (numeración de filas) y **render paginado por bloques de 24** con botón "Cargar más" + contador "Mostrando X de Y". El fetch sigue trayendo el listado completo (metadata chica); si el dataset crece, mover la paginación al servidor.
- **Orden por fecha en `/dashboard` y `/screenings`**: `ScreeningsBrowser` ordena client-side por la primera función próxima y agrega un toggle `Fecha ↑ / ↓` (ascendente por defecto). Antes `/dashboard` dependía del orden arbitrario de PostgREST. También se corrigió el filtro por día (ahora alcanza con que _algún_ horario coincida, no solo `screening_times[0]`) y la columna "Próxima función" usa el horario futuro más cercano.

### 2026-11-08 — /cinemas en el dashboard y correcciones de datos de Paris, Texas y The Virgin

- **`/cinemas` movido al route group `(dashboard)`**: el listado y el detalle (`/cinemas/[slug]`) heredan sidebar + `SiteHeader` + contenedor, sin `min-h-screen`/`max-w` propio. Sin sesión el sidebar muestra "Todas" (`/screenings`) y "Cines" (`/cinemas`). `NavMain` marca activo también en subrutas y `SiteHeader` resuelve el título por prefijo (ej. `/cinemas/[slug]` → "Cines"). El botón "Volver a cines" del detalle se mantiene.
- **Parser de meses nombrados** (`extractNamedMonthDates`): la regex anterior perdía días intermedios y no manejaba varios meses separados por `;`. Ahora divide por `[;·]`, captura la lista completa de días y usa la hora de la línea como fallback. The Virgin of the Quarry Lake → Borges genera las 7 fechas (21, 22, 29/11; 5, 6, 12, 13/12).
- **Datos corregidos en DB**: Paris, Texas → Casa de la Provincia de Buenos Aires (447) queda solo con 6/11 (se borró el 15/11, que pertenece a Cine Teatro York). The Virgin of the Quarry Lake → Biblioteca del Congreso (396) queda solo con 5/11 (se borraron las fechas de diciembre que pertenecen a Borges) y Borges (398) recupera 21, 22, 29/11 y 6/12. El parser actual genera estos valores, así que la próxima corrida del scraper los mantiene.

### 2026-11-07 — /screenings en el dashboard, header mobile, link a la lista y corridas de scraping

- **`/screenings` movido al route group `(dashboard)`**: hereda el shell (sidebar + `SiteHeader` + contenedor) en vez de tener su propio `min-h-screen`/`max-w` y botón "Volver". `(dashboard)/layout.tsx` ahora resuelve la sesión (`supabase.auth.getUser()`) y le pasa `isLoggedIn` a `AppSidebar`: con sesión se ve el nav completo + `NavUser`; sin sesión solo "Todas" (`/screenings`) y "Cines" (`/cinemas`) más un botón "Iniciar sesión". `NavSecondary` se oculta sin sesión.
- **Header mobile de `/`**: el nav inline (Acerca/Cartelera/Cines) ahora es `hidden sm:flex`; en mobile se abre desde un `DropdownMenu` (hamburguesa) y el botón de sesión queda siempre visible (antes se desbordaba).
- **Link a la lista de Letterboxd**: `https://letterboxd.com/lamateroric/list/funciones-en-buenos-aires/` agregado en el FAQ ("¿Qué tan actualizada está la información...?") y en el footer. `FAQItem.answer` pasó de `string` a `React.ReactNode` para permitir el enlace.
- **Corridas de scraping**: tabla `scrape_runs` (`db/migrations/006-scrape-runs.sql`, **aplicada en prod el 2026-11-07**) + helper `scripts/utils/scrape-run.util.ts` (`startScrapeRun`/`finishScrapeRun`). `scrape-list.ts` registra inicio/fin y `entries_processed`; si el registro falla, el scraping sigue igual. Server action `getLastScrapeRun()` + badge client `LastScrapeBadge` ("Última búsqueda: dd/mm HH:MM") en `/dashboard` y `/screenings` (se oculta si la tabla no existe o no hay corridas). Solo el scraper de la lista registra corridas por ahora; los demás pueden adoptar el helper.

### 2026-11-07 — Fix del parser de notas de la lista (fecha → cine)

- **`list-note-parser.ts`**: las notas de la lista arrancan con la fecha y después el cine; el parser ahora cierra el bloque anterior cuando aparece un horario nuevo y asigna los bloques `Unknown` al cine siguiente. Se descartan bloques sin cine y se rechazan descripciones ("Entrada gratuita (35 mm)") como nombre de cine.
- **Dato corregido en DB**: Paris, Texas → "Casa de la Provincia de Buenos Aires" queda solo con 6/11; el 15/11 pertenece a "Cine Teatro York" (ya existía). Se eliminó el horario duplicado del 15/11.
- **Impacto**: 22 films tenían el segundo cine sin funciones; el total parseado pasó de 545 a 567 datetimes. El resto se completa en la próxima corrida del cron semanal.

### 2026-10-11 — Seguir directores desde /screenings + batch de UX en cines/dashboard

- **Seguir directores desde las funciones**: el nombre del director (grilla, tabla y modal de detalle) abre `DirectorDetailDialog` reutilizando el modal de `/directors`. `getDirectorDetail` ahora funciona sin sesión (director público + `source: null` + filmografía vacía); sin login el botón es "Iniciá sesión para seguir" → `/login`. El follow se guarda como `source: 'manual'` (nunca lo pisa el recálculo).
- **Detalle de cine**: columnas `website_url`/`instagram_url` (migración `005-cinemas-social-links.sql`, aplicada en prod) + botones "Sitio web"/"Instagram". Ojo: `cinemas.url` es placeholder de la app para cines auto-descubiertos, por eso los enlaces se completan a mano (MALBA: malba.org.ar + @museomalba; Lumiton: lumiton.ar).
- **Contador de películas en /cinemas**: fix de query: el filtro sobre `screening_times` sin `!inner` traía TODAS las screenings (971, incluidas viejas sin funciones futuras); ahora con `screening_times!inner(...)` + `.gte` cuenta películas únicas reales (342 screenings, verificado contra DB). Subtítulo con "N cines con funciones en cartelera".
- **Sidebar**: ítem "Todas" → `/screenings`, Instagram en Contacto. "Volver" en `/screenings` y `/cinemas` va a `/dashboard` con sesión, si no a `/`. `/notifications` sin sección "Cines". Icono visible de Correo en `/settings` (estaba `text-white`).

### 2026-10-10 — Pantalla "Cines" con mapa + backfill de coordenadas

- **`/cinemas`** (público): listado de cines con funciones en cartelera (conteo futuro) + mapa Leaflet (client lazy, `react-leaflet` v5 + React 19). **`/cinemas/[slug]`**: detalle con dirección, link al sitio, mapa con pin y grilla de funciones via `/api/screenings/all?cinema_id=X`.
- **Navegación**: el nombre del cine en la card de funciones (`screenings/card.tsx`) ahora enlaza a `/cinemas/[slug]`; ítem "Cines" en la sidebar del dashboard.
- **`cinemas`**: columnas nuevas `address`, `lat`, `lng` (migración `db/migrations/001-cinemas-geo.sql`, aplicada en prod).
- **Backfill**: geocoded por dirección vía Nominatim (~36/69 cines con coords; 38 de los cines con funciones futuras en el mapa). Validación de plausibilidad (coords vs esperadas ±0.3°) para evitar falsos positivos de topónimos repetidos (ej: Teatro San Martín había resuelto a San Martín/santa Fe; "Roque Sáenz Peña 1150" a Junín).
- **Cines sin sede fija** (quedan sin coords, no aparecen en el mapa): cineclubes itinerantes y ciclos únicos sin dirección pública (ej: **La Bomba cine** — proyecta en bares, confirmado por su propio Instagram; Sala Norita, Cine Filo, Macabras, Sala Lúcida, Errante Cine, Cine Club Adrogué, Cine con puré, etc.). Encargarse SOLO si se les encuentra dirección estable.

### 2026-09-09 — Auto-follow al importar CSV + feedback post-import en /directors

- **`saveMoviesAction` ahora evalúa el auto-follow al subir**: para las pelis del CSV que ya tienen `director_id` en `movies`, agrupa por director, evalúa `shouldFollowDirector` con TODAS las user_movies del usuario (no solo el lote) y crea `user_directors` con `source: auto` al instante, respetando overrides manuales (no pisa `source: manual`). Lógica nueva `syncAutoFollows` en `src/app/actions/movies.ts`, DRY con `director-preference.ts`.
- **Criterio actualizado** (`src/lib/services/director-preference.ts`): **≥ 4 pelis vistas O ≥ 1 peli con rating ≥ 4★** (antes: ≥ 2 vistas Y ≥ 50% con ≥ 3.5★, o ≥ 1 con 5★). `getDirectorMetrics` sigue para la justificación UI.
- **Feedback post-import**: `getDirectors()` devuelve `recentImports` (últimas 10 pelis subidas, ventana 72h) con `hasDirector` por peli; el banner en `/directors` lista ✅/⏳ ("📥 Subiste N película(s)"). empty state contextual al filtro activo (Seguidos con vistos disponibles → sugiere cambiar filtro).
- **Toast de import**: muestra "N películas importadas (M directores seguidos automáticamente)".
- **Pendiente de diseño**: el auto-follow en la subida cubre solo pelis con director ya en DB; las pelis nuevas siguen esperando al cron `scrape:movie-directors` (cada 3 días) — decisión consciente (Firecrawl solo en cron).

### 2026-08-29 — Filtro de pelis de nicho en el pipeline de movie-directors

- Nueva columna `movies.watches` (miembros que vieron la peli en Letterboxd, desde el CSI endpoint).
- `scrape:movie-directors` ahora obtiene `watches` de cada peli y el endpoint `/api/movies/batch` la persiste; si `watches < 800` la marca como procesada sin trackear director → sale de la cola (evita el stuck loop de pelis sin poster en Letterboxd, ej. "Fugs").
- `/api/movies/pending` excluye `watches < MIN_WATCHES` (800), pero sigue incluyendo las pelis sin `watches` aún (NULL) para poder scrapearlas la primera vez.
- **Pendiente en prod**: correr `alter table public.movies add column watches int;`

### 2026-08-16 — Modal refinado: estrellas, buscador funcional y listado reactivo

- **Estrellas estilo Letterboxd** en la filmografía del modal (relleno fraccional por estrella, soporta medios — los ratings del CSV van de 0.5 a 5).
- **Buscador funcional** en `/directors`: `DirectorsGrid` (client) filtra por nombre en vivo; dropdown Filtrar con Seguidos/Vistos/Alfabético; contador dinámico; empty state diferenciado (sin datos vs sin resultados). `filters.tsx` eliminado (era UI muerta).
- **Listado reactivo**: al dejar de seguir desde el modal, el director se quita del grid sin recargar (callback `onPreferenceChanged`); badge se actualiza en vivo. Loader spinner en el botón de la acción en curso.

### 2026-08-16 — Algoritmo fase 1 implementado, modal de detalle, fixes de pipeline

- **Criterio en código compartido** (`src/lib/services/director-preference.ts`): `shouldFollowDirector(films)` — ≥ 2 vistas Y ≥ 50% con ≥ 3.5★, o ≥ 1 con 5★; + `getDirectorMetrics` para la justificación UI. Lo usan `movies/batch` y `recalculate` (DRY).
- **`user_directors.source`** (`auto | manual`): los overrides manuales sobreviven al recálculo. Migración pendiente en prod.
- **`POST /api/directors/recalculate`** (Bearer): recalcula para todos los usuarios, agrega los que cumplen, quita los `auto` que ya no cumplen, nunca toca `manual`. Evita re-scrapear películas.
- **Modal de detalle** (`src/components/directors/detail-dialog.tsx`): click en card → estado (badge), justificación ("Viste n pelis, m con 3.5★ (x%)" / "5★ en..."), filmografía vista con ratings, acciones Seguir / Dejar de seguir.
- **Card**: badge de estado reemplaza al botón "Deshabilitar" muerto; contador de directores en el listado.
- **Fix ratings CSV**: `letterboxd.ts` persistía `undefined` siempre; ahora parsea y `saveMoviesAction` guarda el rating en `user_movies` (upsert que actualiza al re-subir).
- **Fix workflows CI**: los 3 workflows (`scrape-directors`, `scrape-screenings`, `send-notifications`) hacían `npm install` suelto con `cache: pnpm` (→ "Path Validation Error" en GA) y `pnpm/action-setup@v2` (Node 20 deprecado). Alineados al patrón de `scrape-movie-data.yml`: `pnpm install --no-frozen-lockfile` + `pnpm exec tsx` + action-setup@v4.

### 2026-08-16 — Feature lista de Letterboxd implementada

- **`scripts/scrape-list.ts`**: scraper principal que pagina la lista "Funciones en Buenos Aires" de lamateroric (4 páginas, ~333 films). Extrae datos del film (slug, título, año), parsea las notas (cine, dirección, fechas/horarios), resuelve directores (DB primero, luego scrape de film page con rate limiting 2s), y envía batches de 50 al endpoint.
- **`scripts/services/list/list-note-parser.ts`**: parser puro de notas HTML. Maneja formatos argentinos: "Del 13 al 19", "13/8 a las 15:00 hs", "15, 22 y 29 de Agosto a las 18:00 hs", multi-cine por nota, multi-sala, URLs en `<a>`.
- **`POST /api/list/batch`** (Bearer): endpoint dedicado. Por cada entrada: find/create cinema (nuevos con `enabled: false`), find/create movie por slug, find/create director + link, upsert screening deduplicado por (movie, cinema, screening_time_text), insert screening_time con primer día de la ventana/rango a la primera hora indicada.
- **Workflow GA** semanal (lunes): `scrape-letterboxd-list.yml` con patrón pnpm.
- **`pnpm scrape:letterboxd-list`** agregado a package.json.
- **Decisión de diseño**: ventanas "Del X al Y" generan un screening con `screening_times` = primer día de la ventana a la primera hora; `screening_time_text` = texto crudo de la nota completa. El mail muestra el texto crudo (honesto, sin mentir sobre la fecha).
- **Decisión de librería**: se descartaron librerías de terceros (todas Python y frágiles) y la API oficial (by-request, OAuth2). Se usó cheerio propio, patrón ya probado en el proyecto.

### 2026-08-16 — Decisiones de producto: algoritmo fase 1, settings, CTA y feature lista

Brainstorming con el usuario; quedan definidas estas decisiones y direcciones:

**Algoritmo fase 1 — umbrales por default (definidos 2026-08-16):**

- Un director entra a `user_directors` como "seguido (auto)" si cumple **cualquiera** de:
  - **Criterio cantidad**: `pelis_vistas >= 2` Y `>= 50%` de esas pelis con `rating >= 3.5` (la "mayoría le gustó"), O
  - **Criterio estrella**: `>= 1` peli con `rating = 5` (la amó; aunque haya visto una sola).
- Regla simple y explicable en UI. El **override manual** (forzar seguimiento o dejar de seguir) cubre los edge cases restantes.
- Los **overrides manuales sobreviven** al recálculo: si el usuario deja de seguir un director, no se reactiva solo al re-importar.
- **Recálculo**: se evalúa al importar el CSV (los ratings solo cambian al re-importar). Los overrides manuales no se pisan.
- Prerequisito: **persistir ratings** del `ratings.csv` (bug P3: `rating: isNaN(...) ? undefined : undefined` en `letterboxd.ts`).
- Tooltip en la card del director: "Viste n películas, m con 3.5★ o más (x%)" mostrando el cálculo.
- **Explicar el porqué también en los emails** (template.builder.ts): "X se proyecta en Malba — de Christopher Nolan, tu director favorito".

**Sidebar:**

- Nuevo ítem **Configuración** ✅ (implementado 2026-08-16 — ruta `/settings`, antes "Perfil").
- Botón **Actualizar Datos** reutilizando `UploadDialog` (componente standalone — cero duplicación) — pendiente.

**Configuración (v1 hardcodeada, solo diseño ✅ implementada 2026-08-16 en `/settings`):**

- Pantalla con secciones y controles **disabled**: rango de notificaciones (próxima semana vs 14 días), frecuencia de resumen, umbrales de directores favoritos (con la regla actual explicada), cines monitoreados.
- Sin lógica de envío todavía.

**Detalle de director — formato decidido: MODAL** (aprobado 2026-08-16):

- Al clickear la card del director se abre un modal con: estado (seguido/visto), acciones seguir/dejar de seguir, y filmografía vista con sus ratings (mini-lista).

**Feature lista de Letterboxd ("Funciones en Buenos Aires"):**

- **Implementado (2026-08-16)**: `scrape-list.ts` + `list-note-parser.ts` + `POST /api/list/batch` + workflow semanal. Ver "Cambios recientes" arriba para detalles.
- Decisión: cines nuevos se crean con `enabled=false` (la lista ES la fuente). Ventanas sin horario puntual generan un screening con primer día de la ventana + texto crudo en `screening_time_text`.

### 2026-08-16 — Descartado el refactor del scraper al JSON de Letterboxd

- Se intentó reemplazar el parseo HTML por el endpoint `/film/<slug>/json/`. Resultado: **403 de Cloudflare** para axios y fetch de Node ("Just a moment..."); curl y el HTML público pasan (200). La protección es selectiva por TLS fingerprint sobre la ruta `/json/`.
- Se revirtió el cambio completo; el scraper HTML actual (cheerio) sigue siendo la vía correcta para el pipeline Node de GitHub Actions.

### 2026-08-28 — Lista de Letterboxd bloqueada por challenge de Cloudflare → Firecrawl

- **Síntoma**: `scrape:letterboxd-list` devolvía "Found 0 valid entries" en el runner de GitHub Actions. La lista `/list/funciones-en-buenos-aires/detail/` empezó a devolver el challenge de Cloudflare ("Just a moment...", `cf-mitigated: challenge`, HTTP 403) para clientes HTTP no-navegador.
- **Diagnóstico (verificado empíricamente)**:
  - En IPs de datacenter (GitHub Actions) el challenge es **sistemático** para la página de lista, sin importar método (axios o curl) ni User-Agent.
  - Desde IP residencial, **curl local pasa** (200 + contenido); axios local NO (403 challenge). La protección combina reputación de IP + TLS fingerprint.
  - Las páginas de film/prefil individuales (`/film/x/`, `/director/x/`) **no** reciben challenge (director-profiles procesó 245/254 por axios en el runner).
- **Solución implementada**: `scrape-list.ts` ahora fetcha las páginas de la **lista** vía **Firecrawl** (`POST /v2/scrape` con `formats: ["html"]`), que atraviesa el challenge y devuelve el HTML crudo con la misma estructura (`div.listitem.js-listitem`, `data-item-slug`, notas). Las **film pages** siguen por axios (`fetchFilmPage`, no gastan créditos).
- **Config**: requiere `FIRECRAWL_API_KEY` (`.env` local + secret `FIRECRAWL_API_KEY` en GitHub Actions). Plan gratis: 1.000 créditos/mes recurrentes (~4 páginas de lista por corrida semanal → ~16/mes; sobra de sobra).
- **Fix extra**: `scrape-list.ts` no cargaba `dotenv` en local → agregado `import "dotenv/config"` (ya lo hacían send-notifications y cleanup-orphans).
- **Fallback**: si Firecrawl falla, `fetchPage` intenta curl local (solo útil con IP residencial local).

### 2026-08-26 — Filtrado de películas por vistas + slug + rediseño mail

- **Filtro de vistas**: `scrape-directors.ts` ahora obtiene watch count de cada película vía el CSI endpoint de Letterboxd (`/csi/film/{slug}/stats/`) y filtra las que tengan < 800 vistas. Usa curl vía child_process (Cloudflare bloquea TLS fingerprint de Node.js — axios y fetch devuelven 403).
- **Slug en filmografía**: `batch-update` ahora guarda el slug al crear películas desde la filmografía (antes se perdía).
- **Rediseño de mail**: eliminados links de Instagram, Twitter, Facebook y "Powered by Ciénaga" del footer; eliminado botón "Reservar →" de las cards de películas; actualizado ©2025 a ©2026.
- **RLS en Supabase**: Supabase envía warning sobre RLS deshabilitado. Es una **decisión consciente** — proyecto personal, la anon key tiene acceso total. No activar RLS salvo que cambie el modelo de datos.
