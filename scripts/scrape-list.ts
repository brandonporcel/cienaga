import "dotenv/config";

import axios, { AxiosResponse } from "axios";
import * as cheerio from "cheerio";
import { execSync } from "child_process";

import { validateEnvironmentVariables } from "./utils/validation.util";
import {
  finishScrapeRun,
  getLastSourceUpdatedAt,
  startScrapeRun,
} from "./utils/scrape-run.util";
import { parseListNote } from "./services/list/list-note-parser";

interface ListEntry {
  filmSlug: string;
  filmTitle: string;
  filmYear: number;
  directorName?: string;
  directorUrl?: string;
  posterUrl?: string;
  cinemaName: string;
  cinemaAddress?: string;
  screeningTimeText: string;
  screeningDatetimes: string[];
  description?: string;
  originalUrl: string;
}

interface FilmInfo {
  director?: string;
  directorUrl?: string;
  posterUrl?: string;
}

interface ParsedFilmName {
  title: string;
  year: number;
}

class ListScrapingOrchestrator {
  private apiBaseUrl: string;
  private secretKey: string;
  private baseUrl = "https://letterboxd.com";
  private listSlug = "lamateroric/list/funciones-en-buenos-aires";
  private source = "letterboxd-list";
  private userAgent =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  constructor() {
    const { baseUrl, secretKey } = validateEnvironmentVariables();
    this.apiBaseUrl = baseUrl;
    this.secretKey = secretKey;
  }

  async execute(): Promise<void> {
    console.log("🎬 Starting Letterboxd list scraping...");

    // Antes de scrapear verificamos si la lista cambió desde la última corrida
    // exitosa. Si el timestamp "Updated" no cambió, salimos sin gastar
    // páginas de Firecrawl.
    const upstreamUpdatedAt = await this.getListUpdatedAt();
    if (
      upstreamUpdatedAt &&
      (await this.isListAlreadyProcessed(upstreamUpdatedAt))
    ) {
      console.log(
        `⏭️  La lista no cambió desde la última corrida (${upstreamUpdatedAt}). Se omite el scraping.`,
      );
      return;
    }

    const runId = await startScrapeRun(this.source);
    let entriesProcessed = 0;

    try {
      const totalPages = await this.getTotalPages();
      console.log(`📋 Found ${totalPages} pages to process`);

      const allEntries: ListEntry[] = [];

      for (let page = 1; page <= totalPages; page++) {
        console.log(`\n📄 Processing page ${page}/${totalPages}...`);
        const entries = await this.scrapePage(page);
        allEntries.push(...entries);
        console.log(`   Found ${entries.length} valid entries on page ${page}`);

        if (page < totalPages) {
          await this.delay(2000);
        }
      }

      console.log(`\n📊 Total entries collected: ${allEntries.length}`);
      entriesProcessed = allEntries.length;

      if (allEntries.length === 0) {
        console.log("✅ No valid entries found");
        // No persistimos `source_updated_at`: si el parser devolvió 0 entries
        // por un cambio de layout, queremos reintentar en la próxima corrida
        // en vez de skipearla para siempre por un timestamp sin cambios.
        await finishScrapeRun(runId, {
          status: "success",
          entriesProcessed,
        });
        return;
      }

      const batchSize = 20;
      let totalCreated = 0;
      let totalUpdated = 0;
      let totalSkipped = 0;
      let totalErrors = 0;

      for (let i = 0; i < allEntries.length; i += batchSize) {
        const batch = allEntries.slice(i, i + batchSize);
        console.log(
          `\n📤 Sending batch ${Math.floor(i / batchSize) + 1} (${batch.length} entries)...`,
        );

        try {
          const result = await this.sendBatch(batch);
          totalCreated += result.created;
          totalUpdated += result.updated;
          totalSkipped += result.skipped;
          totalErrors += result.errors.length;
        } catch (error) {
          console.error(`❌ Batch failed: ${error}`);
          totalErrors += batch.length;
        }

        if (i + batchSize < allEntries.length) {
          await this.delay(1000);
        }
      }

      console.log("\n📊 Scraping completed:");
      console.log(`   ✅ Created: ${totalCreated}`);
      console.log(`   🔄 Updated: ${totalUpdated}`);
      console.log(`   ⏭️  Skipped: ${totalSkipped}`);
      console.log(`   ❌ Errors: ${totalErrors}`);

      await finishScrapeRun(runId, {
        status: "success",
        entriesProcessed,
        sourceUpdatedAt: upstreamUpdatedAt,
      });
    } catch (error) {
      await finishScrapeRun(runId, {
        status: "error",
        entriesProcessed,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      console.error("💥 Fatal error:", error);
      process.exit(1);
    }
  }

  private async getTotalPages(): Promise<number> {
    const $ = await this.fetchPage(`${this.baseUrl}/${this.listSlug}/detail/`);
    const pages = $(".pagination li.paginate-page").length;
    return pages > 0 ? pages : 1;
  }

  private async scrapePage(page: number): Promise<ListEntry[]> {
    const pageUrl =
      page === 1
        ? `${this.baseUrl}/${this.listSlug}/detail/`
        : `${this.baseUrl}/${this.listSlug}/detail/page/${page}/`;

    const $ = await this.fetchPage(pageUrl);
    const entries: ListEntry[] = [];

    $("div.listitem.js-listitem").each((_, element) => {
      try {
        const $entry = $(element);
        const $poster = $entry.find(
          'div.react-component[data-component-class="LazyPoster"]',
        );

        const filmSlug = $poster.attr("data-item-slug");
        const filmNameRaw = $poster.attr("data-item-name") || "";


        if (!filmSlug || !filmNameRaw) return;

        const film = this.parseFilmName(filmNameRaw);
        if (!film) return;

        const noteHtml = $entry
          .find("div.body-text.-prose.-reset.notes.js-collapsible-text")
          .html();

        if (!noteHtml) return;

        const parsedNotes = parseListNote(noteHtml);
        const originalUrl = `${this.baseUrl}/film/${filmSlug}/`;

        for (const note of parsedNotes) {
          if (!note.cinemaName || !note.schedule || note.schedule.datetimes.length === 0) continue;

          entries.push({
            filmSlug,
            filmTitle: film.title,
            filmYear: film.year,
            cinemaName: note.cinemaName,
            cinemaAddress: note.cinemaAddress,
            screeningTimeText: note.fullTimeText,
            screeningDatetimes: note.schedule.datetimes,
            description: note.description,
            originalUrl,
          });
        }
      } catch (error) {
        console.error(`❌ Error processing entry: ${error}`);
      }
    });

    // Deduplicar por filmSlug para no scrapear la misma peli dos veces
    const resolvedSlugs = new Map<string, FilmInfo>();

    for (const entry of entries) {
      const needPoster = !entry.posterUrl;
      const needDirector = !entry.directorName;
      const alreadyResolved = resolvedSlugs.has(entry.filmSlug);

      if (alreadyResolved) {
        // Reusar info ya resuelta
        const cached = resolvedSlugs.get(entry.filmSlug)!;
        if (!entry.directorName && cached.director) entry.directorName = cached.director;
        if (!entry.directorUrl && cached.directorUrl) entry.directorUrl = cached.directorUrl;
        if (!entry.posterUrl && cached.posterUrl) entry.posterUrl = cached.posterUrl;
        continue;
      }

      if (needDirector || needPoster) {
        try {
          const filmInfo = await this.resolveDirector(
            entry.filmSlug,
            entry.filmTitle,
            entry.filmYear,
            needPoster,
          );
          resolvedSlugs.set(entry.filmSlug, filmInfo);

          if (!entry.directorName && filmInfo.director) {
            entry.directorName = filmInfo.director;
          }
          if (!entry.directorUrl && filmInfo.directorUrl) {
            entry.directorUrl = filmInfo.directorUrl;
          }
          if (!entry.posterUrl && filmInfo.posterUrl) {
            entry.posterUrl = filmInfo.posterUrl;
          }
          await this.delay(2000);
        } catch (error) {
          console.error(
            `   ⚠️  Could not resolve info for ${entry.filmTitle}: ${error}`,
          );
          resolvedSlugs.set(entry.filmSlug, {});
        }
      }
    }

    return entries;
  }

  private parseFilmName(raw: string): ParsedFilmName | null {
    const match = raw.match(/^(.+?)\s*\((\d{4})\)$/);
    if (!match) return null;
    return { title: match[1].trim(), year: parseInt(match[2]) };
  }

  private async resolveDirector(
    filmSlug: string,
    title: string,
    year: number,
    needPoster: boolean,
  ): Promise<FilmInfo> {
    // Si no necesitamos poster, intentar resolver导演 de la DB
    if (!needPoster) {
      try {
        const response = await axios.get(
          `${this.apiBaseUrl}/api/movies/search`,
          {
            params: { title, year },
            headers: { Authorization: `Bearer ${this.secretKey}` },
          },
        );

        if (response.data.directorId || response.data.director) {
          return { director: response.data.directorName || undefined };
        }
      } catch {
        // Movie not found in DB, fall through to scraping
      }
    }

    // Scrapear film page para director + poster
    const filmUrl = `${this.baseUrl}/film/${filmSlug}/`;
    const $ = await this.fetchFilmPage(filmUrl);

    let director: string | null = null;
    let directorUrl: string | null = null;

    // Intentar extraer director + URL del link
    const $directorLink = $('a[href*="/director/"]').first();
    if ($directorLink.length) {
      director = $directorLink.text().trim() || null;
      const href = $directorLink.attr("href");
      if (href) {
        directorUrl = href.startsWith("http")
          ? href
          : `${this.baseUrl}${href}`;
      }
    }

    if (!director) {
      director = $('meta[name="twitter:data1"]').attr("content") || null;
    }

    if (!director) {
      const jsonLdScript = $('script[type="application/ld+json"]').first().text();
      if (jsonLdScript) {
        try {
          const data = JSON.parse(jsonLdScript);
          if (data.director?.name) {
            director = data.director.name;
          } else if (Array.isArray(data.director) && data.director[0]?.name) {
            director = data.director[0].name;
          }
        } catch {
          // Ignore JSON parse errors
        }
      }
    }

    // Extraer poster del JSON-LD (poster real, portrait) — NO usar og:image que es el fondo
    let posterUrl: string | undefined;

    const jsonLdScript = $('script[type="application/ld+json"]').first().text();
    if (jsonLdScript) {
      try {
        const cleanJson = jsonLdScript.replace(/\/\*.*?\*\//gs, "").trim();
        const data = JSON.parse(cleanJson);
        if (data.image && typeof data.image === "string") {
          posterUrl = data.image;
        }
      } catch {
        // ignore
      }
    }

    // Safety net: si el poster tiene un aspect ratio landscape (>1.2 ancho/alto), descartarlo
    // porque no es un poster real — es una imagen de fondo
    // Formato URL: .../film-poster/{id}-{slug}-{x}-{w}-{y}-{h}-crop.jpg
    if (posterUrl) {
      const widthMatch = posterUrl.match(/-\d+-(\d+)-\d+-(\d+)-crop/);
      if (widthMatch) {
        const w = parseInt(widthMatch[1]);
        const h = parseInt(widthMatch[2]);
        if (w > h * 1.2) {
          posterUrl = undefined;
        }
      }
    }

    return { director: director?.trim() || undefined, directorUrl: directorUrl || undefined, posterUrl };
  }

  private async sendBatch(
    entries: ListEntry[],
  ): Promise<{ created: number; updated: number; skipped: number; errors: string[] }> {
    try {
      const response: AxiosResponse = await axios.post(
        `${this.apiBaseUrl}/api/list/batch`,
        { entries },
        {
        headers: { Authorization: `Bearer ${this.secretKey}` },
        timeout: 60000,
        },
      );

      const data = response.data;
      console.log(
        `   ✅ Processed: ${data.processed}, Created: ${data.created}, Updated: ${data.updated}, Skipped: ${data.skipped}`,
      );

      if (data.errors?.length > 0) {
        console.log(`   ❌ Errors: ${data.errors.length}`);
        data.errors.forEach((e: string) => console.log(`      - ${e}`));
      }

      return {
        created: data.created || 0,
        updated: data.updated || 0,
        skipped: data.skipped || 0,
        errors: data.errors || [],
      };
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.data) {
        console.error(`   ❌ Batch ${error.response.status}:`, JSON.stringify(error.response.data, null, 2));
      }
      throw error;
    }
  }

  /**
   * Compara el timestamp "Updated" actual de la lista con el último que se
   * procesó en una corrida exitosa.
   *
   * Si no hay estado guardado, o alguno de los dos valores no es una fecha
   * válida, devuelve `false` para scrapear igual: preferimos scrapear de más
   * antes que saltear una actualización por falta de datos.
   */
  private async isListAlreadyProcessed(
    upstreamUpdatedAt: string,
  ): Promise<boolean> {
    const lastProcessed = await getLastSourceUpdatedAt(this.source);
    if (!lastProcessed) return false;

    const current = Date.parse(upstreamUpdatedAt);
    const last = Date.parse(lastProcessed);
    if (Number.isNaN(current) || Number.isNaN(last)) return false;

    return current <= last;
  }

  /**
   * Obtiene el timestamp "Updated" de la lista desde su página raíz.
   * Letterboxd lo expone como
   * `<span class="updated">Updated <time datetime="...">`.
   * Si no se puede obtener (Firecrawl caído o layout distinto), devuelve null
   * y el scraper hace la corrida completa.
   */
  private async getListUpdatedAt(): Promise<string | null> {
    const url = `${this.baseUrl}/${this.listSlug}/`;
    try {
      const html = await this.fetchRawHtml(url);
      if (!html) return null;

      const $ = cheerio.load(html);
      const datetime = $("span.updated time[datetime]").attr("datetime");
      return datetime?.trim() || null;
    } catch (error) {
      console.warn(
        `   ⚠️  No se pudo leer la última actualización de la lista: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Descarga el HTML crudo de una página de Letterboxd.
   *
   * Cloudflare protege las páginas de lista con un challenge ("Just a
   * moment...", cf-mitigated: challenge) que bloquea a TODO cliente HTTP
   * no-navegador (axios Y curl) desde IPs de datacenter (GitHub Actions).
   * Firecrawl atraviesa el challenge y devuelve el HTML crudo. Si falla,
   * intentamos curl local (útil en desarrollo, no en el runner).
   */
  private async fetchRawHtml(url: string): Promise<string | null> {
    const apiKey = process.env.FIRECRAWL_API_KEY;

    if (apiKey) {
      try {
        const response = await axios.post(
          "https://api.firecrawl.dev/v2/scrape",
          { url, formats: ["html"] },
          { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 45000 },
        );

        const html: string | undefined = response.data?.data?.html;
        if (html && typeof html === "string") return html;

        console.warn(`   ⚠️  Firecrawl no devolvió HTML para ${url}.`);
      } catch (error) {
        console.warn(
          `   ⚠️  Firecrawl falló para ${url}: ${(error as Error).message}`,
        );
      }
    } else {
      console.warn(
        "   ⚠️  FIRECRAWL_API_KEY no está definida; se intenta con curl local.",
      );
    }

    // Fallback: curl local (IP residencial). No sirve en el runner pero es útil local.
    try {
      const localHtml = execSync(
        `curl -s -L --max-time 20 -A "${this.userAgent}" -H "Referer: https://letterboxd.com/" "${url}"`,
        { encoding: "utf-8", maxBuffer: 10 * 1024 * 1024 },
      );
      if (localHtml) return localHtml;
    } catch {
      // ignore, devolvemos null
    }

    return null;
  }

  /**
   * Obtiene una página de la LISTA de Letterboxd con el HTML que el parser ya
   * sabe leer (div.listitem.js-listitem, data-item-slug, notas).
   */
  private async fetchPage(url: string): Promise<cheerio.CheerioAPI> {
    if (!process.env.FIRECRAWL_API_KEY) {
      throw new Error(
        "FIRECRAWL_API_KEY no está definida. Configurala en .env para scrapear la lista de Letterboxd.",
      );
    }

    const html = await this.fetchRawHtml(url);
    if (!html) return cheerio.load("");

    const loaded = cheerio.load(html);
    const hasContent =
      html.includes("js-listitem") ||
      html.includes("js-list-detailed-entry") ||
      html.includes("/director/") ||
      html.includes("application/ld+json");

    if (hasContent) return loaded;

    console.warn(`   ⚠️  No se obtuvo contenido de la lista para ${url}.`);
    return cheerio.load("");
  }

  /**
   * Obtiene una página de FILM individual de Letterboxd por axios.
   * Las páginas de film individuales no tienen el challenge de Cloudflare
   * (se verificó con director-profiles: 245/254 OK por axios en el runner),
   * así que no gastamos créditos de Firecrawl en ellas.
   */
  private async fetchFilmPage(url: string): Promise<cheerio.CheerioAPI> {
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("Timeout")), 12000);
      });
      const scrapePromise = axios.get(url, {
        headers: {
          "User-Agent": this.userAgent,
          Referer: "https://letterboxd.com/",
        },
        timeout: 10000,
      });
      const response: AxiosResponse = await Promise.race([
        scrapePromise,
        timeoutPromise,
      ]);
      return cheerio.load(response.data);
    } catch (error) {
      console.warn(
        `   ⚠️  falló fetch film page ${url}: ${(error as Error).message}`,
      );
      return cheerio.load("");
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

async function main(): Promise<void> {
  const orchestrator = new ListScrapingOrchestrator();
  await orchestrator.execute();
}

if (require.main === module) {
  main();
}
