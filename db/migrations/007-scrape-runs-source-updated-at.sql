-- Migración: registrar la última actualización de la fuente scrapeada.
--
-- Permite saltear el scraping de la lista de Letterboxd cuando el timestamp
-- "Updated" de la lista no cambió desde la última corrida exitosa: el cron
-- compara el valor actual contra esta columna y, si es igual, no scrapea.
--
-- Ejecutar en el SQL editor de Supabase (pendiente de aplicar en prod).
-- Reflejado en db/schema.sql y docs/database.md.
-- Sin RLS (decisión del proyecto: tablas públicas sin RLS, anon key con acceso total).

alter table public.scrape_runs
  add column if not exists source_updated_at timestamptz;

comment on column public.scrape_runs.source_updated_at is
  'Timestamp de última actualización de la fuente (ej. "Updated" de la lista de Letterboxd) al momento de la corrida exitosa.';
