# Arquitectura

> Fuente de verdad de flujo de datos y decisiones de arquitectura. Última actualización: 2026-11-18.

## Visión general

Ciénaga cruza el historial de Letterboxd de un usuario con la cartelera de cines de Buenos Aires y le avisa por email cuando se proyecta una película relevante. Es un proyecto personal: un solo dueño, sin planes de multi-tenant por ahora.

## Stack y despliegue

- **App**: Next.js 15.5 (App Router, Turbopack) + React 19, desplegada en Vercel.
- **Base de datos + Auth**: Supabase (PostgreSQL, PostgREST, Auth).
- **Email**: Resend.
- **Scraping**: scripts `tsx` en `scripts/`, ejecutados por GitHub Actions con cron.
- **Paquete**: pnpm. Node.js 24+ (ver `docs/roadmap.md` — upgrade pendiente desde Node 20).

## Clientes de Supabase

| Cliente      | Archivo                       | Key                             | Uso                                                     |
| ------------ | ----------------------------- | ------------------------------- | ------------------------------------------------------- |
| Server (SSR) | `src/lib/supabase/server.ts`  | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Server actions, API routes                              |
| Service      | `src/lib/supabase/service.ts` | `SUPABASE_SERVICE_ROLE_KEY`     | `ScreeningsService`, endpoints de batch — **salta RLS** |
| Browser      | `src/lib/supabase/client.ts`  | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Cliente (auth)                                          |

⚠️ La service key vive en el runtime de la app (server actions del dashboard la usan), no solo en scripts. No debe filtrarse al bundle del cliente.

## Autenticación y rutas protegidas

- `src/middleware.ts` protege `/dashboard`, `/directors` y `/settings` (redirige al home sin sesión).
- `/unsubscribe` es pública (accesible desde emails sin sesión).
- Server actions validan sesión con `getUserOrThrow()` (`src/lib/helpers/get-server-user.ts`).
- Los endpoints consumidos por scripts validan `Authorization: Bearer <CRON_SECRET_KEY>` (comparación de strings). Excepciones públicas: `GET /api/cinemas`, `GET /api/screenings/featured`, `GET /api/movies/count-pending`.

## Flujo 1 — Importación de Letterboxd (usuario)

1. El usuario sube `watched.csv` y `ratings.csv` desde el botón **Actualizar Datos** del header del dashboard (disponible en todas las rutas con sesión; `src/components/directors/upload-dialog.tsx`).
2. `src/lib/services/letterboxd.ts` parsea los CSVs en el **cliente** (Papa.parse) y deduplica por título+año.
3. `saveMoviesAction` (`src/app/actions/movies.ts`) — server action:
   - Busca cada película por `title + year` (no por URL: Letterboxd exporta la misma peli como `/film/slug/` o `boxd.it/xxxx`). Si hay duplicados históricos, elige la fila con director/poster.
   - Si no existe, la inserta con `national_title`.
   - Hace upsert de las relaciones en `user_movies` (`onConflict: user_id,movie_id`).

✅ **Duplicados históricos migrados (2026-11-18)**: se unificaron 156 grupos `title+year` (misma pelí con URL canónica y corta), repuntando 278 `user_movies` a la fila con `screenings`/slug y borrando la sobrante. No quedan duplicados en `movies`. Ver `docs/roadmap.md`.

## Flujo 2 — Scraping de datos de películas (GitHub Actions, cada 12 horas)

```
scrape-movie-data.ts
  → GET /api/movies/pending          (Bearer; movies sin director_id ni poster_url, orden created_at DESC)
  → scraper Letterboxd por película  (axios directo → Firecrawl rawHtml si Cloudflare bloquea)
  → POST /api/movies/batch           (Bearer; asigna director_id, poster, duración, etc.)
      └─ además genera user_directors: cualquier user con user_movies de un director lo sigue
```

⚠️ **Hallazgo (2026-08-16)**: el endpoint JSON de Letterboxd (`/film/<slug>/json/`) responde **403 a clientes Node** (axios y fetch — fingerprint TLS bloqueado por Cloudflare); solo responde a curl/browsers. No usar ese endpoint desde los scripts. Ver `docs/roadmap.md`.

⚠️ **Cloudflare y GitHub Actions (2026-11-18)**: desde el 2026-10-31 Cloudflare también bloquea la film page HTML (`/film/<slug>/`) desde IPs de datacenter. El fetch directo falla y el pipeline quedaba sin progreso. `LetterboxdScraperService.scrapeMovieData` ahora reintenta con Firecrawl (`formats: ["rawHtml"]`, conserva JSON-LD/meta) cuando no encuentra director. La film page ya trae "Watched by X members", así que se evita la llamada extra al CSI cuando está disponible.

## Flujo 3 — Scraping de perfiles de directores (GitHub Actions, diario)

```
scrape-directors.ts
  → GET /api/directors/pending       (Bearer; directores sin tmdb_id)
  → scraper de perfil                (avatar, bio, filmografía, tmdb_id)
  → CSI endpoint por película        (curl → watch count desde Letterboxd)
  → filtra películas con < 800 vistas
  → POST /api/directors/batch-update (Bearer; incluye slug)
```

⚠️ **Bug conocido**: `processMovie` inserta películas sin `national_title` (NOT NULL) → falla. Ver `docs/roadmap.md`.

## Flujo 4 — Scraping de carteleras (GitHub Actions, diario)

```
scrape-screenings.ts
  → GET /api/cinemas?enabled=true    (público)
  → ScraperFactory                   (solo Malba y Lumiton tienen scraper)
  → POST /api/screenings/batch       (Bearer; crea screenings + screening_times)
```

⚠️ **Bug conocido**: `findOrCreateDirector` inserta directores sin `slug` (NOT NULL) → los directores nuevos nunca se crean y las películas asociadas se descartan. Ver `docs/roadmap.md`.

## Flujo 4.5 — Scraping de lista Letterboxd (GitHub Actions, semanal)

```
scrape-list.ts
  → lee el timestamp "Updated" de la página raíz de la lista vía Firecrawl
      → si no cambió respecto de scrape_runs.source_updated_at (última corrida exitosa) → sale sin scrapear
      → si no se puede leer el timestamp o el estado → continúa (fail-open)
  → registra la corrida en scrape_runs (startScrapeRun → status "running")
  → pagina la lista /list/funciones-en-buenos-aires/detail/ (4 páginas, ~333 films)
  → extrae datos del film (slug, título, año) y nota HTML
  → parseListNote() → cinema + dirección + fechas/horarios (formatos argentinos)
  → resuelve director: movies table primero, luego scrape de /film/<slug>/ (rate limiting 2s)
  → POST /api/list/batch (Bearer; batches de 50)
      → find/create cinema (enabled=false para nuevos)
      → find/create movie por slug
      → find/create director + link
      → upsert screening identificado por movie+cinema (2026-10-10: antes por movie+cinema+text)
      → insert/update screening_times
  → finishScrapeRun (status "success" + entries_processed + source_updated_at, o "error" + error_message)
```

⚠️ **Skip por lista sin cambios (2026-12-03)**: antes de scrapear, `getListUpdatedAt()` lee `<span class="updated"><time datetime="...">` de la página raíz vía Firecrawl (1 crédito) y lo compara con `scrape_runs.source_updated_at` de la última corrida exitosa. Si no cambió, el proceso termina sin registrar corrida ni paginar. Si no hay estado guardado o el timestamp no se puede leer, se hace la corrida completa (fail-open). El valor se persiste al cerrar la corrida con éxito, salvo que el parser haya devuelto 0 entries (para no skipearla para siempre ante un cambio de layout).

⚠️ La corrida se registra en `scrape_runs` (tablas `006-scrape-runs.sql` y `007-scrape-runs-source-updated-at.sql`); si el insert/update falla, el scraping continúa igual. El badge "Última búsqueda" de `/dashboard` y `/screenings` lee la última corrida exitosa con `getLastScrapeRun()`; las corridas skipeadas no lo modifican.

⚠️ Los cines nuevos se crean con `enabled=false` porque la lista ES la fuente (no necesitan scraper). Las ventanas "Del X al Y" generan un screening con `screening_times` = primer día a la primera hora indicada; el `screening_time_text` contiene el texto crudo de la nota.

⚠️ **Dedupe (2026-10-10)**: un screening se identifica por `(movie_id, cinema_id)`, NO por el texto. @lamateroric edita la lista constantemente y el texto cambiaba en cada corrida → se insertaba una función nueva por semana. `processEntry` ahora: si una función existente **solapa** instantes exactos con las nuevas fechas → la actualiza (reemplaza times + texto); si no solapa pero la más reciente no tiene fechas futuras (venció) → la reutiliza como target muerto; si no solapa y tiene fechas futuras (función nueva real del mismo cine) → inserta aparte. Al actualizar, absorbe el resto del grupo del mismo (movie, cinema): migra fechas futuras únicas (`> now`, no presentes en el target) y borra los screenings duplicados y sus times. El POST reporta `created`/`updated`/`skipped`/`errors`. Limpieza histórica ejecutada 2026-10-10 (1219 → 971 screenings).

## Flujo 5 — Dashboard personalizado

- Server action `getPersonalizedScreenings` (`src/app/actions/screenings.ts`) → `ScreeningsService.getPersonalizedScreenings` (`src/lib/services/screenings.service.ts`).
- Usa el **service client** (salta RLS). Consulta `screening_times` entre `now` y `now + 30 días`:
  - por `screenings.movie_id IN (user_movies del usuario)`, y
  - por `screenings.movies.director_id IN (user_directors del usuario)`.
- Agrupa por `screening.id` con sus `screening_times` ordenados por fecha (dedupe por `time.id`: la query devuelve la misma fila dos veces si la peli está vista **y** el director es seguido).
- Los filtros de cine/búsqueda se aplican client-side en `/dashboard` (bug conocido: no filtran la grilla — ver roadmap).
- El orden por fecha también se resuelve client-side en `ScreeningsBrowser` (compartido con `/screenings`): primera función próxima ascendente/descendente, para no depender del orden de PostgREST (que no garantiza orden sin `order` explícito).
- Los campos `includeWatched`, `includeUnwatched`, `minUserRating`, `onlyFavoriteDirectors` de `ScreeningFilters` están **sin uso** (código muerto).

## Flujo 6 — Notificaciones (GitHub Actions, cada 3 días)

```
send-notifications.ts
  → ScreeningsService.getMatchedScreeningsForNotifications(cutoff = now + 14 días)
  → notification.service.ts          (agrupa por usuario vía user_directors)
  → POST /api/users/bulk             (Bearer; emails de usuarios)
  → email.service.ts                 (Resend, templates en scripts/templates/)
  → POST /api/notifications/log      (Bearer; registra envíos en notifications)
```

⚠️ **Bugs conocidos**: no hay dedup entre corridas (se reenvía todo cada 3 días), link de unsubscribe inexistente, `from` usa `onboarding@resend.dev` (dominio de prueba). Ver `docs/roadmap.md`.

## Seguridad (estado actual, proyecto personal)

- RLS habilitado **solo** en `public.users` (sin policies). Todas las demás tablas están abiertas a la anon key por PostgREST: `movies`, `directors`, `screenings`, `screening_times`, `user_movies`, `user_directors`, `notifications`, `cinemas`.
- Decisión consciente: no priorizar RLS mientras el proyecto sea personal (ver `docs/roadmap.md`). No asumir seguridad de datos en el diseño nuevo.
- El `CRON_SECRET_KEY` es la única barrera real de los endpoints de scripts.

## Endpoints de la API (estado real, agosto 2026)

### Consumidos por scripts (Bearer)

| Método | Ruta                            | Descripción                                                   |
| ------ | ------------------------------- | ------------------------------------------------------------- |
| GET    | `/api/movies/pending?limit=`    | Películas sin director ni poster                              |
| GET    | `/api/movies/count-pending`     | Conteo (público, filtro distinto al de pending)               |
| POST   | `/api/movies/batch`             | Asigna directores/metadatos + genera user_directors           |
| GET    | `/api/directors/pending?limit=` | Directores sin tmdb_id                                        |
| POST   | `/api/directors/batch-update`   | Actualiza perfiles de directores                              |
| POST   | `/api/screenings/batch`         | Crea screenings + screening_times                             |
| POST   | `/api/list/batch`               | Crea screenings desde la lista Letterboxd (crea cines nuevos) |
| POST   | `/api/users/bulk`               | Emails de usuarios por ids                                    |
| POST   | `/api/notifications/log`        | Registra envíos (GET y POST validan Bearer)                   |

### Públicos

| Método | Ruta                        | Descripción                                              |
| ------ | --------------------------- | -------------------------------------------------------- |
| GET    | `/api/cinemas?enabled=true` | Cines monitoreados                                       |
| GET    | `/api/screenings/featured`  | Home público (⚠️ sin orden ni filtro de fecha — roadmap) |

### Server actions (sesión del usuario)

- `saveMoviesAction` (importación CSV), `getPersonalizedScreenings` (dashboard), más actions de directores/cinemas en `src/app/actions/`.

> El README documenta `POST /api/movies/upload`, `GET /api/user/dashboard` y `GET /api/screenings/personalized` — **no existen** (reemplazados por server actions). Actualizar README pendiente en roadmap.

## Convenciones de datos

- `screening_times.screening_datetime` es la única fuente de horarios parseados; `screenings.screening_time_text` es el texto crudo del cine (o de la nota de la lista Letterboxd).
- Horarios en `timestamptz` (UTC). Filtros de dashboard/notificaciones usan `now()` del runtime.
- Dedupe de películas: `title + year + url`.
