import { createServiceClient } from "@/lib/supabase/service";

export type ScrapeRunStatus = "success" | "error";

/**
 * Registra el inicio de una corrida de scraping en `scrape_runs`.
 * Devuelve el id para cerrarla al terminar (o null si falla el registro:
 * el scraping debe seguir funcionando aunque la tabla no exista todavía).
 */
export async function startScrapeRun(source: string): Promise<string | null> {
  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("scrape_runs")
      .insert({ source, status: "running" })
      .select("id")
      .single();

    if (error) {
      console.error(
        `⚠️  No se pudo registrar la corrida (${source}):`,
        error.message,
      );
      return null;
    }
    return data.id;
  } catch (error) {
    console.error(`⚠️  No se pudo registrar la corrida (${source}):`, error);
    return null;
  }
}

/** Cierra la corrida con su resultado final. */
export async function finishScrapeRun(
  id: string | null,
  result: {
    status: ScrapeRunStatus;
    entriesProcessed?: number;
    errorMessage?: string;
    /** Timestamp "Updated" de la fuente cuando la corrida terminó bien. */
    sourceUpdatedAt?: string | null;
  },
): Promise<void> {
  if (!id) return;

  const baseUpdate = {
    status: result.status,
    finished_at: new Date().toISOString(),
    entries_processed: result.entriesProcessed ?? null,
    error_message: result.errorMessage ?? null,
  };

  try {
    const supabase = createServiceClient();
    const { error } = await supabase
      .from("scrape_runs")
      .update({
        ...baseUpdate,
        source_updated_at: result.sourceUpdatedAt ?? null,
      })
      .eq("id", id);

    if (!error) return;

    // Si la columna `source_updated_at` todavía no existe (migración 007
    // pendiente de aplicar), reintentamos sin ella para no dejar la corrida
    // en "running" y romper el badge "Última búsqueda".
    console.error(
      "⚠️  No se pudo cerrar la corrida con source_updated_at, reintentando sin esa columna:",
      error.message,
    );

    const { error: retryError } = await supabase
      .from("scrape_runs")
      .update(baseUpdate)
      .eq("id", id);

    if (retryError) {
      console.error("⚠️  No se pudo cerrar la corrida:", retryError.message);
    }
  } catch (error) {
    console.error("⚠️  No se pudo cerrar la corrida:", error);
  }
}

/**
 * Devuelve el `source_updated_at` de la última corrida exitosa para una
 * fuente, o `null` si nunca se procesó (o si la tabla/columna todavía no
 * existe). En caso de error se devuelve `null` para que el scraper haga una
 * corrida completa en vez de saltearla por falta de estado.
 */
export async function getLastSourceUpdatedAt(
  source: string,
): Promise<string | null> {
  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("scrape_runs")
      .select("source_updated_at")
      .eq("source", source)
      .eq("status", "success")
      .not("source_updated_at", "is", null)
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      console.error(
        `⚠️  No se pudo leer el estado de la fuente (${source}):`,
        error.message,
      );
      return null;
    }

    return data?.source_updated_at ?? null;
  } catch (error) {
    console.error(`⚠️  No se pudo leer el estado de la fuente (${source}):`, error);
    return null;
  }
}
