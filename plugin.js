/// <reference path="./kino.d.ts" />
/**
 * VerAni.me plugin for Kino — 1.0.1
 * https://verani.me/ — anime sub / latino
 *
 * v1.0.1: episodes devuelve { series, episodes } (Kino invalid_output con items);
 *   home devuelve array de filas (no { rows }); parse caps más robusto.
 * UI estilo AnimeAV1 (TabBar, rieles, titleGrid, FAB búsqueda).
 * Resolve: data-url de servidores + kino-resolver / browser.capture.
 */

const HOST = "https://verani.me";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const MAX_HOME = 24;
const MAX_SEARCH = 48;
const MAX_BROWSE = 40;
const MAX_EPS = 400;

// ---------------- util ----------------

function log(...args) {
  try {
    kino.log(...args);
  } catch (_) {}
}

function cfg(key, fallback) {
  try {
    const v = kino.config.get(key);
    return v != null && v !== "" ? v : fallback;
  } catch (_) {
    return fallback;
  }
}

function esKinoError(e) {
  return !!e && typeof e.name === "string" && e.name.indexOf("KinoError_") === 0;
}

function decodeEntities(s) {
  return String(s || "")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, function (_, n) {
      return String.fromCharCode(parseInt(n, 10));
    })
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(s) {
  return String(s || "").replace(/<[^>]+>/g, "");
}

function quitarEspacios(t) {
  return String(t == null ? "" : t).replace(/\s+/g, " ").trim();
}

function recortar(t, n) {
  t = quitarEspacios(t);
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function absUrl(u) {
  if (!u) return "";
  u = String(u).replace(/&amp;/g, "&").trim();
  if (u.indexOf("//") === 0) return "https:" + u;
  if (/^https?:\/\//i.test(u)) return u;
  if (u.charAt(0) === "/") return HOST + u;
  return HOST + "/" + u;
}

function slugFromUrl(url) {
  const m = String(url || "").match(/verani\.me\/([^\/?#]+)\/?(?:$|\?|#)/i);
  if (m) return m[1].toLowerCase();
  const m2 = String(url || "").match(/\/([a-z0-9][a-z0-9-]{1,120})\/?(?:$|\?|#)/i);
  return m2 ? m2[1].toLowerCase() : "";
}

function headers(extra) {
  const h = {
    "User-Agent": UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
    Referer: HOST + "/",
  };
  if (extra) for (const k in extra) h[k] = extra[k];
  return h;
}

// ---------------- red ----------------

async function bajarTexto(url, opts) {
  opts = opts || {};
  const timeoutMs = opts.timeoutMs != null ? opts.timeoutMs : 14000;
  const r = await kino.fetch(url, {
    headers: headers(opts.headers),
    timeoutMs: timeoutMs,
  });
  if (r.status === 429) {
    throw kino.error("rate_limited", "verani.me limitando peticiones");
  }
  if (!r.ok) {
    throw kino.error(
      r.status === 404 ? "not_found" : "unavailable",
      "HTTP " + r.status + " " + url
    );
  }
  let text = "";
  try {
    text = r.text();
  } catch (_) {
    text = "";
  }
  if (
    text &&
    (text.indexOf("cf-browser-verification") >= 0 ||
      text.indexOf("Just a moment") >= 0 ||
      text.indexOf("Espere mientras se verifica") >= 0 ||
      text.indexOf("Please wait while your request") >= 0 ||
      text.indexOf("Un momento") >= 0)
  ) {
    if (opts.allowBrowser !== false && kino.browser && kino.browser.fetch) {
      try {
        const br = await kino.browser.fetch(url, {
          headers: headers(opts.headers),
          timeoutMs: Math.max(timeoutMs, 22000),
        });
        if (br && br.ok) {
          try {
            return br.text();
          } catch (_) {}
        }
      } catch (e) {
        log("browser.fetch fail", String(e && e.message ? e.message : e));
      }
    }
    throw kino.error("unavailable", "cloudflare challenge", {
      userMessage:
        "VerAni.me bloqueó la petición (Cloudflare). Reintenta en unos segundos.",
    });
  }
  return text || "";
}

async function bajarTextoSuave(url, opts) {
  try {
    return await bajarTexto(url, opts);
  } catch (e) {
    if (esKinoError(e) && e.name.indexOf("KinoError_rate_limited") === 0) throw e;
    return "";
  }
}

// ---------------- caché streams ----------------

function streamCacheEnabled() {
  const v = cfg("streamCache", "on");
  return v !== false && v !== "off" && v !== "0" && v !== 0;
}

function streamCacheTtlSec() {
  const m = parseInt(String(cfg("streamCacheTtl", "480")), 10);
  if (!m || m < 60) return 480;
  return Math.min(3600, m);
}

function streamCacheKey(ref, idx) {
  return "va:stream:" + String(ref || "").slice(0, 120) + ":" + (idx == null ? "auto" : String(idx));
}

function readStreamCache(key) {
  try {
    if (!kino.storage || !kino.storage.get) return null;
    const raw = kino.storage.get(key);
    if (!raw) return null;
    const o = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!o || !o.url || !o.ts) return null;
    const age = (Date.now() - o.ts) / 1000;
    const ttl = o.ttlS || streamCacheTtlSec();
    if (age >= ttl) return null;
    return o;
  } catch (_) {
    return null;
  }
}

function writeStreamCache(key, url, headersObj, ttlS) {
  try {
    if (!streamCacheEnabled() || !kino.storage || !kino.storage.set) return;
    const payload = {
      url: url,
      headers: headersObj || undefined,
      ts: Date.now(),
      ttlS: ttlS || streamCacheTtlSec(),
    };
    kino.storage.set(key, JSON.stringify(payload));
  } catch (_) {}
}

// ---------------- parse helpers ----------------

function parseAnimeCards(html) {
  const items = [];
  const seen = {};
  // content-card anime-card con onclick o enlace
  const reCard =
    /class="[^"]*content-card[^"]*anime-card[^"]*"[^>]*(?:onclick="window\.location\.href='([^']+)'"[^>]*)?>([\s\S]*?)(?=<div class="content-card|<\/section|<\/main|$)/gi;
  let m;
  const chunks = [];
  // Fallback más simple: enlaces a series + img card-img
  const reSimple =
    /<a[^>]+href="(https?:\/\/verani\.me\/([a-z0-9][a-z0-9-]{1,120})\/?)"[^>]*>[\s\S]*?<img[^>]+(?:src|data-src)="([^"]+)"[^>]*(?:alt="([^"]*)")?[^>]*>/gi;
  while ((m = reSimple.exec(html))) {
    const url = m[1];
    const slug = m[2].toLowerCase();
    if (
      !slug ||
      seen[slug] ||
      /^(animes|peliculas|genero|etiqueta|categorias|author|page|wp-|proximos|favoritos|tops|peticiones|chat|emision|inicio)/i.test(
        slug
      )
    )
      continue;
    seen[slug] = true;
    const poster = absUrl(m[3]);
    const title = decodeEntities(m[4] || slug.replace(/-/g, " "));
    items.push({
      id: slug,
      ref: slug,
      title: recortar(title, 120),
      poster: poster,
      kind: "series",
      url: url,
    });
    if (items.length >= MAX_BROWSE) break;
  }
  // También cards con onclick
  if (items.length < 8) {
    const reOn =
      /content-card anime-card[^>]*onclick="window\.location\.href='(https?:\/\/verani\.me\/([a-z0-9][a-z0-9-]{1,120})\/?)'[^>]*>[\s\S]*?<img[^>]+src="([^"]+)"[^>]*(?:alt="([^"]*)")?/gi;
    while ((m = reOn.exec(html))) {
      const slug = m[2].toLowerCase();
      if (seen[slug]) continue;
      if (/^(animes|peliculas|genero)/i.test(slug)) continue;
      seen[slug] = true;
      items.push({
        id: slug,
        ref: slug,
        title: recortar(decodeEntities(m[4] || slug.replace(/-/g, " ")), 120),
        poster: absUrl(m[3]),
        kind: "series",
        url: m[1],
      });
      if (items.length >= MAX_BROWSE) break;
    }
  }
  return items;
}

function parseEpisodeLinks(html, seriesSlug) {
  const eps = [];
  const seen = {};
  // 1) Enlaces directos a /serie/capitulo-...
  const re =
    /href="(https?:\/\/verani\.me\/([a-z0-9-]+)\/(capitulo-[^"\/?#]+))\/?"/gi;
  let m;
  while ((m = re.exec(html))) {
    const url = m[1];
    const slugSerie = m[2].toLowerCase();
    const capPath = m[3].replace(/\/+$/, "");
    if (seriesSlug && slugSerie !== seriesSlug) continue;
    // saltar menú / próximos
    if (/^(proximos|animes|peliculas)$/i.test(slugSerie)) continue;
    const key = slugSerie + "/" + capPath;
    if (seen[key]) continue;
    seen[key] = true;
    let num = 0;
    const nm = capPath.match(/capitulo-(\d+)/i);
    if (nm) num = parseInt(nm[1], 10) || 0;
    // título: buscar en el bloque cercano al href
    let label = "";
    const around = html.slice(Math.max(0, m.index - 80), m.index + 900);
    const tM =
      around.match(
        /capitulo-card-title[^>]*>([\s\S]*?)<\//i
      ) ||
      around.match(
        /class="[^"]*cap-(?:title|name|num)[^"]*"[^>]*>([\s\S]*?)<\//i
      ) ||
      around.match(/Cap[ií]tulo\s*(\d+)/i);
    if (tM) {
      label = stripTags(decodeEntities(tM[1])).replace(/\s+/g, " ").trim();
    }
    if (!label || label.length < 2) {
      label = num ? "Capítulo " + num : capPath.replace(/^capitulo-/i, "Cap. ");
    }
    label = label
      .replace(/^(LAT|SUB|Español Latino|Español España)\s*/i, "")
      .trim();
    if (num) label = "Capítulo " + num;
    // still desde img cercana
    let still = "";
    const imgM = around.match(
      /<img[^>]+(?:src|data-src)="(https?:\/\/[^"]+)"/i
    );
    if (imgM) still = absUrl(imgM[1]);
    eps.push({
      id: key,
      ref: key,
      title: recortar(label, 100),
      number: num || 0,
      url: url,
      series: slugSerie,
      still: still || undefined,
    });
    if (eps.length >= MAX_EPS) break;
  }
  // dedupe por número (quedarse con el primero / más completo)
  const byNum = {};
  const uniq = [];
  for (let i = 0; i < eps.length; i++) {
    const n = eps[i].number;
    if (n > 0) {
      if (byNum[n]) continue;
      byNum[n] = true;
    }
    uniq.push(eps[i]);
  }
  uniq.sort(function (a, b) {
    const na = a.number || 0;
    const nb = b.number || 0;
    if (na && nb && na !== nb) return na - nb;
    return String(a.ref).localeCompare(String(b.ref));
  });
  // si no había número, asignar secuencial para Kino (number > 0)
  let auto = 1;
  for (let i = 0; i < uniq.length; i++) {
    if (!(uniq[i].number > 0)) {
      uniq[i].number = auto++;
      if (!/^Cap[ií]tulo/i.test(uniq[i].title)) {
        uniq[i].title = "Capítulo " + uniq[i].number;
      }
    }
  }
  return uniq;
}

function parseServers(html) {
  const servers = [];
  const seen = {};
  // Bloques con data-url (orden de attrs variable)
  const reBlock =
    /<(?:button|div|a|li|span)[^>]*data-url="(https?:\/\/[^"]+)"[^>]*>/gi;
  let m;
  while ((m = reBlock.exec(html))) {
    const tag = m[0];
    const url = absUrl(m[1]);
    if (!url || seen[url] || /facebook\.com|twitter|instagram/i.test(url)) continue;
    seen[url] = true;
    const labM = tag.match(/data-label="([^"]*)"/i);
    const idioM = tag.match(/data-idioma="([^"]*)"/i);
    const servM = tag.match(/data-servidor="([^"]*)"/i);
    servers.push({
      id: (servM && servM[1]) || "s" + servers.length,
      url: url,
      label: decodeEntities((labM && labM[1]) || "Servidor " + (servers.length + 1)),
      idioma: decodeEntities((idioM && idioM[1]) || ""),
    });
  }
  // data-url suelto en cualquier tag
  if (servers.length === 0) {
    const re2 = /data-url="(https?:\/\/[^"]+)"/gi;
    while ((m = re2.exec(html))) {
      const url = absUrl(m[1]);
      if (!url || seen[url] || /facebook\.com|twitter|instagram/i.test(url)) continue;
      seen[url] = true;
      servers.push({
        id: "s" + servers.length,
        url: url,
        label: "Servidor " + (servers.length + 1),
        idioma: "",
      });
    }
  }
  // iframes de respaldo
  if (servers.length === 0) {
    const reI = /<iframe[^>]+src="(https?:\/\/(?!www\.facebook)[^"]+)"/gi;
    while ((m = reI.exec(html))) {
      const url = absUrl(m[1]);
      if (!url || seen[url]) continue;
      seen[url] = true;
      servers.push({
        id: "iframe" + servers.length,
        url: url,
        label: "Embed " + (servers.length + 1),
        idioma: "",
      });
    }
  }
  return servers;
}

function hostFamily(url) {
  const h = String(url || "").toLowerCase();
  if (/voe\.sx|voe-network|jilliadesigns|reputationsheriff|goofy-banana|byselapuix/i.test(h))
    return "voe";
  if (/bysekoze|byse\.io|filemoon|byse/i.test(h)) return "byse";
  if (/mixdrop|miixdrop|mxdrop|mdbekjwqa/i.test(h)) return "mixdrop";
  if (/doodstream|dood\.(wf|li|la|to|so)/i.test(h)) return "dood";
  if (/vidara\.so/i.test(h)) return "vidara";
  if (/streamwish|strwish|sfastwish/i.test(h)) return "streamwish";
  if (/mp4upload/i.test(h)) return "mp4upload";
  return "other";
}

function rankServers(servers) {
  const prefer = String(cfg("preferServer", "auto")).toLowerCase();
  const preferLang = String(cfg("preferLang", "any")).toLowerCase();
  const scored = servers.map(function (s, i) {
    let score = 100 - i;
    const fam = hostFamily(s.url);
    const idio = String(s.idioma || "").toLowerCase();
    if (prefer !== "auto" && fam === prefer) score += 50;
    if (preferLang === "latino" && /latino|lat/i.test(idio)) score += 30;
    else if (preferLang === "sub" && /sub|japonés|japones/i.test(idio)) score += 30;
    else if (preferLang === "castellano" && /españa|castellano|español españa/i.test(idio))
      score += 30;
    // familias más fiables primero si auto
    if (prefer === "auto") {
      if (fam === "voe") score += 20;
      else if (fam === "byse") score += 15;
      else if (fam === "mixdrop") score += 10;
    }
    return { s: s, score: score, fam: fam };
  });
  scored.sort(function (a, b) {
    return b.score - a.score;
  });
  return scored.map(function (x) {
    return x.s;
  });
}

// ---------------- resolve embeds ----------------

async function resolverConKino(url, referer) {
  try {
    if (!kino.plugins || !kino.plugins.call) return null;
    const res = await kino.plugins.call("resolver", "resolve", {
      url: url,
      referer: referer || HOST + "/",
    });
    if (res && res.url) return res;
  } catch (e) {
    log("kino-resolver", String(e && e.message ? e.message : e));
  }
  return null;
}

async function captureEmbed(url) {
  if (!kino.browser || typeof kino.browser.capture !== "function") return null;
  try {
    const cap = await kino.browser.capture(url, {
      timeoutMs: 12000,
      waitMs: 2500,
    });
    if (!cap) return null;
    const media = cap.media || cap.streams || [];
    const list = Array.isArray(media) ? media : [];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      const u = m && (m.url || m.src);
      if (!u) continue;
      if (/\.(m3u8|mp4)(\?|$)/i.test(u) || m.type === "hls" || m.type === "mp4") {
        return {
          url: u,
          headers: m.headers || { Referer: url, "User-Agent": UA },
          type: /\.m3u8/i.test(u) ? "hls" : "mp4",
        };
      }
    }
  } catch (e) {
    log("browser.capture", String(e && e.message ? e.message : e));
  }
  return null;
}

async function resolverEmbed(url, referer, opts) {
  opts = opts || {};
  // 1) kino-resolver
  const via = await resolverConKino(url, referer);
  if (via && via.url) {
    return {
      url: via.url,
      headers: via.headers || { Referer: referer || HOST + "/", "User-Agent": UA },
      type: via.type || (/\.m3u8/i.test(via.url) ? "hls" : "mp4"),
    };
  }
  // 2) capture si se permite
  if (opts.allowBrowser !== false) {
    const cap = await captureEmbed(url);
    if (cap && cap.url) return cap;
  }
  return null;
}

// ---------------- API pública ----------------

export async function search(query, cursor) {
  await null;
  const q = quitarEspacios(
    typeof query === "string" ? query : (query && query.q) || ""
  );
  if (!q) return { items: [] };
  let page = 1;
  if (cursor) {
    const n = parseInt(String(cursor.page || cursor), 10);
    if (n > 1) page = n;
  }
  const url =
    HOST + "/?s=" + encodeURIComponent(q) + (page > 1 ? "&paged=" + page : "");
  const html = await bajarTexto(url, { timeoutMs: 16000 });
  let items = parseAnimeCards(html);
  if (items.length === 0) {
    const re =
      /href="(https?:\/\/verani\.me\/([a-z0-9][a-z0-9-]{1,120})\/?)"[^>]*>[\s\S]{0,400}?<img[^>]+src="([^"]+)"/gi;
    let m;
    const seen = {};
    while ((m = re.exec(html))) {
      const slug = m[2].toLowerCase();
      if (seen[slug] || /^(animes|peliculas|page)/i.test(slug)) continue;
      seen[slug] = true;
      items.push({
        id: slug,
        ref: slug,
        title: recortar(slug.replace(/-/g, " "), 100),
        poster: absUrl(m[3]),
        kind: "series",
        genres: ["anime"],
      });
      if (items.length >= MAX_SEARCH) break;
    }
  }
  for (let i = 0; i < items.length; i++) {
    if (!items[i].genres) items[i].genres = ["anime"];
    if (!items[i].kind) items[i].kind = "series";
  }
  items = items.slice(0, MAX_SEARCH);
  const hasMore = items.length >= 12;
  return {
    items: items,
    next: hasMore ? String(page + 1) : undefined,
  };
}

export async function home() {
  await null;
  const html = await bajarTexto(HOST + "/", { timeoutMs: 16000 });
  const recientes = parseAnimeCards(html).slice(0, MAX_HOME);
  for (let i = 0; i < recientes.length; i++) {
    if (!recientes[i].genres) recientes[i].genres = ["anime"];
    if (!recientes[i].kind) recientes[i].kind = "series";
  }

  // Episodios recientes → abrir la SERIE (ref = slug) para que episodes() funcione
  const epsRec = [];
  const reEp =
    /href="https?:\/\/verani\.me\/([a-z0-9-]+)\/(capitulo-[^"\/?#]+)\/?"/gi;
  let m;
  const seenSerie = {};
  while ((m = reEp.exec(html))) {
    const serie = m[1].toLowerCase();
    if (seenSerie[serie] || /^(proximos|animes|peliculas)$/i.test(serie)) continue;
    seenSerie[serie] = true;
    const numM = m[2].match(/capitulo-(\d+)/i);
    const num = numM ? parseInt(numM[1], 10) : 0;
    const serieTitle = serie.replace(/-/g, " ");
    // poster desde card de la misma serie si existe
    let poster = "";
    for (let r = 0; r < recientes.length; r++) {
      if (recientes[r].ref === serie || recientes[r].id === serie) {
        poster = recientes[r].poster || "";
        break;
      }
    }
    epsRec.push({
      id: serie,
      ref: serie,
      title: recortar(
        (num ? "Cap. " + num + " · " : "") + serieTitle,
        90
      ),
      poster: poster || undefined,
      kind: "series",
      quality: num ? "Ep " + num : undefined,
      genres: ["anime"],
    });
    if (epsRec.length >= 24) break;
  }

  const rows = [];
  if (epsRec.length) {
    rows.push({
      id: "estrenos",
      title: "Estrenos semanales",
      items: epsRec,
      ref: "animes",
      genre: "anime",
    });
  }
  if (recientes.length) {
    rows.push({
      id: "recientes",
      title: "Últimos animes",
      items: recientes,
      ref: "animes",
      genre: "anime",
    });
  }

  try {
    const htmlP = await bajarTextoSuave(HOST + "/peliculas/", { timeoutMs: 12000 });
    if (htmlP) {
      const pelis = parseAnimeCards(htmlP).slice(0, 16);
      for (let i = 0; i < pelis.length; i++) {
        pelis[i].kind = "movie";
        pelis[i].genres = ["anime"];
      }
      if (pelis.length) {
        rows.push({
          id: "peliculas",
          title: "Películas",
          items: pelis,
          ref: "peliculas",
          genre: "anime",
        });
      }
    }
  } catch (_) {}

  // Kino espera el array de filas, no { rows: [...] }
  return rows;
}

export async function browse(ref, cursor) {
  await null;
  let path = String(ref || "").replace(/^\/+/, "");
  if (!path || path === "home") path = "animes";
  if (path.indexOf("genero:") === 0) {
    path = "animes/" + path.slice(7);
  } else if (path.indexOf("tag:") === 0) {
    path = "animes/" + path.slice(4);
  }
  let page = 1;
  if (cursor) {
    const n = parseInt(String(cursor.page || cursor), 10);
    if (n > 1) page = n;
  }
  let url = HOST + "/" + path.replace(/^\/+/, "");
  if (!/\/$/.test(url) && path.indexOf("?") < 0) url += "/";
  if (page > 1) {
    url += (url.indexOf("?") >= 0 ? "&" : "?") + "page=" + page;
  }
  const html = await bajarTexto(url, { timeoutMs: 16000 });
  const items = parseAnimeCards(html).slice(0, MAX_BROWSE);
  for (let i = 0; i < items.length; i++) {
    if (!items[i].genres) items[i].genres = ["anime"];
    if (!items[i].kind) items[i].kind = "series";
  }
  const hasMore = items.length >= 12;
  return {
    items: items,
    next: hasMore ? String(page + 1) : undefined,
  };
}

export async function episodes(ref) {
  await null;
  let slug = String(ref || "")
    .replace(/^https?:\/\/verani\.me\//i, "")
    .replace(/^\/+/, "")
    .replace(/\/$/, "");
  // si viene episodio completo → serie
  if (slug.indexOf("/capitulo-") >= 0) {
    slug = slug.split("/")[0];
  }
  // a veces solo el último segmento
  if (slug.indexOf("/") >= 0) {
    const parts = slug.split("/").filter(Boolean);
    slug = parts[0];
  }
  if (!slug) throw kino.error("invalid", "ref vacío");

  const url = HOST + "/" + slug + "/";
  const html = await bajarTexto(url, { timeoutMs: 18000 });
  let list = parseEpisodeLinks(html, slug);

  if (list.length === 0) {
    // fallback: cualquier /slug/capitulo-N
    const reAlt = new RegExp(
      "/" +
        slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
        "/(capitulo-(\\d+)[^\"/]*)/?",
      "gi"
    );
    const seen = {};
    let m;
    while ((m = reAlt.exec(html))) {
      const n = parseInt(m[2], 10);
      if (!(n > 0) || seen[n]) continue;
      seen[n] = true;
      list.push({
        id: slug + "/" + m[1],
        ref: slug + "/" + m[1],
        title: "Capítulo " + n,
        number: n,
        url: HOST + "/" + slug + "/" + m[1] + "/",
        series: slug,
      });
    }
    list.sort(function (a, b) {
      return (a.number || 0) - (b.number || 0);
    });
  }

  let title = slug.replace(/-/g, " ");
  const tm = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (tm) title = recortar(stripTags(decodeEntities(tm[1])), 120);

  let poster = "";
  const pm =
    html.match(/property=["']og:image["']\s+content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["']\s+property=["']og:image["']/i);
  if (pm) poster = absUrl(pm[1]);

  let overview = "";
  const om =
    html.match(/property=["']og:description["']\s+content=["']([^"']+)["']/i) ||
    html.match(/class="[^"]*sinopsis[^"]*"[^>]*>([\s\S]*?)<\//i);
  if (om) overview = recortar(stripTags(decodeEntities(om[1])), 600);

  if (!list.length) {
    throw kino.error("unavailable", "sin episodios", {
      userMessage: "No se encontraron capítulos para este anime.",
    });
  }

  // Formato Kino (como JKAnime): series + episodes
  const episodesOut = list.map(function (e) {
    return {
      season: 1,
      number: e.number > 0 ? e.number : 1,
      ref: e.ref,
      title: e.title || "Capítulo " + e.number,
      still: e.still || poster || undefined,
    };
  });

  return {
    series: {
      title: title,
      poster: poster || undefined,
      overview: overview || undefined,
      genres: ["anime"],
    },
    episodes: episodesOut,
  };
}

export async function resolve(ref) {
  await null;
  let path = String(ref || "").replace(/^\/+/, "");
  if (!path) throw kino.error("invalid", "ref vacío");

  // cache
  const cacheKey = streamCacheKey(path, "auto");
  if (streamCacheEnabled()) {
    const hit = readStreamCache(cacheKey);
    if (hit && hit.url) {
      return {
        url: hit.url,
        headers: hit.headers || { Referer: HOST + "/", "User-Agent": UA },
        expiresInSeconds: Math.max(
          30,
          (hit.ttlS || streamCacheTtlSec()) - (Date.now() - hit.ts) / 1000
        ),
      };
    }
  }

  // construir URL de episodio
  let pageUrl = path;
  if (path.indexOf("http") !== 0) {
    // series/capitulo-xx-slug o series/capitulo-xx
    if (path.indexOf("/") >= 0) {
      pageUrl = HOST + "/" + path.replace(/\/$/, "") + "/";
    } else {
      // solo slug serie → no resoluble
      throw kino.error("invalid", "Se necesita un episodio concreto");
    }
  }

  // a veces el ref no tiene el slug completo del capítulo; intentar fetch
  let html = await bajarTextoSuave(pageUrl, { timeoutMs: 16000 });
  if (!html && path.indexOf("capitulo-") >= 0) {
    // probar sin trailing extras
    const parts = path.split("/");
    if (parts.length >= 2) {
      const nM = parts[1].match(/capitulo-(\d+)/i);
      if (nM) {
        // buscar enlace real en página de serie
        const serieHtml = await bajarTexto(HOST + "/" + parts[0] + "/", {
          timeoutMs: 16000,
        });
        const eps = parseEpisodeLinks(serieHtml, parts[0]);
        const want = parseInt(nM[1], 10);
        const found = eps.find(function (e) {
          return e.number === want;
        });
        if (found && found.url) {
          pageUrl = found.url;
          html = await bajarTexto(pageUrl, { timeoutMs: 16000 });
        }
      }
    }
  }
  if (!html) {
    throw kino.error("unavailable", "No se pudo cargar el capítulo");
  }

  let servers = rankServers(parseServers(html));
  if (servers.length === 0) {
    throw kino.error("unavailable", "Sin servidores en la página", {
      userMessage: "No hay servidores disponibles para este capítulo.",
    });
  }

  // intentar en orden (máx 4), capture solo al final
  const maxTry = Math.min(4, servers.length);
  let stream = null;
  for (let i = 0; i < maxTry; i++) {
    const s = servers[i];
    try {
      stream = await resolverEmbed(s.url, pageUrl, {
        allowBrowser: i >= maxTry - 1,
      });
      if (stream && stream.url) break;
    } catch (e) {
      log("resolve try", s.label, String(e && e.message ? e.message : e));
    }
  }
  // último recurso: capture en el primero
  if (!stream) {
    for (let i = 0; i < Math.min(3, servers.length); i++) {
      stream = await resolverEmbed(servers[i].url, pageUrl, {
        allowBrowser: true,
      });
      if (stream && stream.url) break;
    }
  }
  if (!stream || !stream.url) {
    throw kino.error("unavailable", "No se pudo obtener el stream", {
      userMessage:
        "No se pudo reproducir. Instala kino-resolver (recomendado) o prueba otro servidor en Ajustes.",
    });
  }

  if (streamCacheEnabled()) {
    writeStreamCache(
      cacheKey,
      stream.url,
      stream.headers,
      streamCacheTtlSec()
    );
  }

  return {
    url: stream.url,
    headers: stream.headers || {
      Referer: pageUrl,
      "User-Agent": UA,
    },
    expiresInSeconds: streamCacheTtlSec(),
  };
}

// ======================== SCREEN (UI AnimeAV1) ========================

const SCR_TABS = [
  { id: "inicio", label: "Inicio", labelEn: "Home" },
  { id: "animes", label: "Animes", labelEn: "Anime" },
  { id: "peliculas", label: "Películas", labelEn: "Movies" },
  { id: "emision", label: "Emisión", labelEn: "Airing" },
  { id: "generos", label: "Géneros", labelEn: "Genres" },
];

const SCR_GENRES = [
  { id: "accion", label: "Acción", path: "/animes/accion/" },
  { id: "aventura", label: "Aventura", path: "/animes/aventura/" },
  { id: "comedia", label: "Comedia", path: "/animes/comedia/" },
  { id: "drama", label: "Drama", path: "/animes/drama/" },
  { id: "fantasia", label: "Fantasía", path: "/animes/fantasia/" },
  { id: "horror", label: "Horror", path: "/animes/horror/" },
  { id: "misterio", label: "Misterio", path: "/animes/misterio/" },
  { id: "romance", label: "Romance", path: "/animes/romance/" },
  { id: "ciencia-ficcion", label: "Ciencia ficción", path: "/animes/ciencia-ficcion/" },
  { id: "seinen", label: "Seinen", path: "/animes/seinen/" },
  { id: "shounen", label: "Shounen", path: "/animes/shounen/" },
  { id: "shoujo", label: "Shoujo", path: "/animes/shoujo/" },
  { id: "isekai", label: "Isekai", path: "/animes/isekai/" },
  { id: "deportes", label: "Deportes", path: "/animes/deportes/" },
  { id: "mecha", label: "Mecha", path: "/animes/mecha/" },
  { id: "slice-of-life", label: "Slice of Life", path: "/animes/slice-of-life/" },
];

const scrMemo = new Map();

function scrCardItem(it) {
  return {
    id: it.id,
    ref: it.ref || it.id,
    title: it.title,
    kind: it.kind || "series",
    poster: it.poster || undefined,
  };
}

function scrTitleCard(it, keyPrefix) {
  const item = scrCardItem(it);
  return {
    type: "titleCard",
    key: (keyPrefix || "c") + "-" + item.id,
    size: "medium",
    item: item,
  };
}

function scrTabBar(active) {
  return {
    type: "TabBar",
    key: "tabs",
    divider: false,
    value: active || "inicio",
    onChanged: "tab",
    tabs: SCR_TABS.map(function (t) {
      return { value: t.id, label: t.label, labelEn: t.labelEn };
    }),
  };
}

function scrLogo() {
  return {
    type: "Row",
    key: "logo",
    gap: 10,
    crossAxisAlignment: "center",
    children: [
      { type: "Icon", name: "movie", color: "primary" },
      {
        type: "Text",
        text: "VerAni.me",
        style: "h4",
      },
    ],
  };
}

function scrRail(title, titleEn, items, ref) {
  const safe = String(title || "r")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 24);
  if (!items || !items.length) return null;
  const children = [
    {
      type: "Row",
      key: "rail-h-" + safe,
      crossAxisAlignment: "center",
      children: [
        {
          type: "Text",
          style: "h4",
          flex: 1,
          text: title,
          textEn: titleEn || title,
        },
      ].concat(
        ref
          ? [
              {
                type: "TextButton",
                key: "more-" + safe,
                labelText: "Ver más",
                labelTextEn: "See more",
                onPressed: { go: { browse: { ref: ref, title: title } } },
              },
            ]
          : []
      ),
    },
    {
      type: "SingleChildScrollView",
      key: "rail-s-" + safe,
      direction: "horizontal",
      children: [
        {
          type: "Row",
          gap: 12,
          children: items.slice(0, 20).map(function (c) {
            return scrTitleCard(c, "r-" + safe);
          }),
        },
      ],
    },
  ];
  return {
    type: "Column",
    key: "rail-" + safe,
    gap: 8,
    children: children,
  };
}

function scrGenreTile(g) {
  return {
    type: "Card",
    key: "g-" + g.id,
    onTap: "openGenre",
    arg: g.id,
    padding: 12,
    children: [
      {
        type: "Column",
        gap: 8,
        crossAxisAlignment: "center",
        children: [
          { type: "Icon", name: "label", color: "primary" },
          {
            type: "Text",
            text: g.label,
            style: "label",
            textAlign: "center",
            maxLines: 2,
          },
        ],
      },
    ],
  };
}

async function scrFetchPath(path) {
  const url = absUrl(path);
  const html = await bajarTexto(url, { timeoutMs: 16000 });
  return parseAnimeCards(html).slice(0, MAX_BROWSE);
}

async function scrLoadInicio() {
  const [rec, pelis] = await Promise.all([
    scrFetchPath("/").catch(function () {
      return [];
    }),
    scrFetchPath("/peliculas/").catch(function () {
      return [];
    }),
  ]);
  return {
    rails: [
      {
        id: "recientes",
        title: "Últimos animes",
        titleEn: "Latest",
        items: rec,
        ref: "animes",
      },
      {
        id: "peliculas",
        title: "Películas",
        titleEn: "Movies",
        items: pelis,
        ref: "peliculas",
      },
    ],
  };
}

async function scrLoadList(path) {
  const items = await scrFetchPath(path);
  return { items: items };
}

async function scrEnsure(key, force) {
  if (!force && scrMemo.has(key)) return scrMemo.get(key);
  let data;
  if (key === "inicio") data = await scrLoadInicio();
  else if (key === "animes") data = await scrLoadList("/animes/");
  else if (key === "peliculas") data = await scrLoadList("/peliculas/");
  else if (key === "emision") data = await scrLoadList("/animes/?estado=en-emision");
  else if (key.indexOf("genre:") === 0) {
    const id = key.slice(6);
    const g = SCR_GENRES.find(function (x) {
      return x.id === id;
    });
    data = await scrLoadList(g ? g.path : "/animes/");
  } else data = { items: [] };
  scrMemo.set(key, data);
  return data;
}

function scrView(ctx) {
  const st = (ctx && ctx.state) || {};
  const lang = (ctx && ctx.lang) || "es";
  const failed = st.failed || {};
  const genreView = st.genreView || null;
  const activeTab = genreView
    ? "generos"
    : SCR_TABS.some(function (t) {
        return t.id === st.tab;
      })
      ? st.tab
      : "inicio";

  const key = genreView ? "genre:" + genreView : activeTab;
  const data = scrMemo.get(key);
  const isFail = !!failed[key];
  const loading = !data && !isFail;

  const bodyChildren = [];

  if (genreView) {
    const g = SCR_GENRES.find(function (x) {
      return x.id === genreView;
    });
    bodyChildren.push({
      type: "Row",
      key: "genre-head",
      crossAxisAlignment: "center",
      children: [
        {
          type: "IconButton",
          key: "back-genre",
          icon: "arrow_back",
          onPressed: "backGenre",
        },
        {
          type: "Text",
          style: "h4",
          flex: 1,
          text: g ? g.label : genreView,
        },
      ],
    });
  }

  if (loading) {
    bodyChildren.push(
      { type: "Skeleton", shape: "card" },
      { type: "Skeleton", shape: "line" },
      { type: "Skeleton", shape: "card" }
    );
  } else if (isFail) {
    bodyChildren.push({
      type: "Column",
      gap: 12,
      crossAxisAlignment: "center",
      children: [
        {
          type: "Text",
          text: lang === "en" ? "Could not load" : "No se pudo cargar",
        },
        {
          type: "Button",
          key: "retry",
          labelText: lang === "en" ? "Retry" : "Reintentar",
          onPressed: "retry",
        },
      ],
    });
  } else if (activeTab === "inicio" && data && data.rails) {
    data.rails.forEach(function (r) {
      const rail = scrRail(r.title, r.titleEn, r.items, r.ref);
      if (rail) bodyChildren.push(rail);
    });
  } else if (activeTab === "generos" && !genreView) {
    bodyChildren.push({
      type: "titleGrid",
      key: "genres-grid",
      columns: 3,
      gap: 10,
      children: SCR_GENRES.map(function (g) {
        return scrGenreTile(g);
      }),
    });
  } else if (data && data.items) {
    bodyChildren.push({
      type: "titleGrid",
      key: "list-" + key,
      columns: 3,
      gap: 10,
      children: data.items.slice(0, 36).map(function (it) {
        return scrTitleCard(it, "g");
      }),
    });
  } else {
    bodyChildren.push({
      type: "Text",
      text: lang === "en" ? "Nothing here" : "Sin resultados",
    });
  }

  const fab = {
    type: "FloatingActionButton",
    key: "searchButton",
    icon: "search",
    onPressed: { go: { search: { q: "" } } },
  };

  return {
    type: "Scaffold",
    key: "scr-root",
    floatingActionButton: fab,
    body: {
      type: "Column",
      gap: 12,
      padding: 12,
      children: [
        {
          type: "Row",
          key: "top",
          crossAxisAlignment: "center",
          children: [
            scrLogo(),
            { type: "Spacer" },
          ],
        },
        genreView
          ? { type: "Text", text: " ", style: "caption" }
          : scrTabBar(activeTab),
        {
          type: "SingleChildScrollView",
          key: "body-scroll",
          children: [
            {
              type: "Column",
              gap: 16,
              children: bodyChildren,
            },
          ],
        },
      ],
    },
  };
}

export async function screen(ctx) {
  await null;
  return scrView(ctx && typeof ctx === "object" ? ctx : {});
}

export async function screenEvent(ev) {
  await null;
  const e = ev && typeof ev === "object" ? ev : {};
  const name = e.name;
  const st = e.state || {};
  const lang = e.lang || "es";
  const value = e.value;
  const arg = e.arg;

  const currentKey = st.genreView
    ? "genre:" + st.genreView
    : SCR_TABS.some(function (t) {
        return t.id === st.tab;
      })
      ? st.tab
      : "inicio";

  if (name === "open" || name === "tick") {
    const key = currentKey;
    if (scrMemo.has(key))
      return name === "open"
        ? { state: { tab: st.tab || "inicio", v: Date.now() } }
        : null;
    const failed = Object.assign({}, st.failed || {});
    try {
      await scrEnsure(key, false);
      delete failed[key];
      return {
        state: { failed: failed, tab: st.tab || "inicio", v: Date.now() },
      };
    } catch (err) {
      failed[key] = true;
      log("screen load", key, String(err && err.message ? err.message : err));
      return {
        state: { failed: failed, v: Date.now() },
        toast: lang === "en" ? "Could not load" : "No se pudo cargar",
      };
    }
  }

  if (name === "tab") {
    const tab = SCR_TABS.some(function (t) {
      return t.id === value;
    })
      ? value
      : "inicio";
    return { state: { tab: tab, genreView: null } };
  }

  if (name === "openGenre") {
    const id = String(arg || value || "");
    const g = SCR_GENRES.find(function (t) {
      return t.id === id;
    });
    if (!g) {
      return {
        toast: lang === "en" ? "Unknown genre" : "Género desconocido",
      };
    }
    const key = "genre:" + id;
    try {
      await scrEnsure(key, false);
      const failed = Object.assign({}, st.failed || {});
      delete failed[key];
      return {
        state: {
          genreView: id,
          tab: "generos",
          failed: failed,
          v: Date.now(),
        },
      };
    } catch (err) {
      return {
        toast:
          lang === "en" ? "Could not load genre" : "No se pudo cargar el género",
      };
    }
  }

  if (name === "backGenre") {
    return { state: { genreView: null, tab: "generos" } };
  }

  if (name === "retry") {
    const key = currentKey;
    scrMemo.delete(key);
    const failed = Object.assign({}, st.failed || {});
    delete failed[key];
    try {
      await scrEnsure(key, true);
      return { state: { failed: failed, v: Date.now() } };
    } catch (err) {
      failed[key] = true;
      return {
        state: { failed: failed, v: Date.now() },
        toast: lang === "en" ? "Could not load" : "No se pudo cargar",
      };
    }
  }

  return null;
}
