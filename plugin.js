/// <reference path="./kino.d.ts" />
/**
 * VerAni.me plugin for Kino — 1.0.3
 * https://verani.me/ — anime sub / latino
 *
 * v1.0.2: extractores locales MixDrop/Dood/media; capture 1x al final del resolve;
 *   stills = poster de la serie; filtra data-url verani.me; browse más rápido.
 * v1.0.1: episodes { series, episodes }; home array de filas.
 * UI estilo AnimeAV1 (TabBar, rieles, titleGrid, FAB búsqueda).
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

function isSitePathSlug(slug) {
  return /^(animes|peliculas|pelicula|genero|etiqueta|categorias|author|page|wp-|proximos|favoritos|tops|peticiones|chat|emision|inicio|noticias|calendario)$/i.test(
    slug || ""
  );
}

/**
 * Parsea .content-card (anime-card | pelicula-card | capitulo-card).
 * Empareja SIEMPRE la img.card-img del mismo bloque con el href del card
 * (onclick o a.card-link) — evita cruces título/carátula.
 */
function parseAnimeCards(html, opts) {
  opts = opts || {};
  const items = [];
  const seen = {};
  const kindDefault = opts.kind || "series";
  const limit = opts.limit || MAX_BROWSE;

  // Partir por cada content-card
  const reBlock =
    /<div[^>]*class="[^"]*content-card[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*content-card|<\/section|<\/main|$)/gi;
  let m;
  while ((m = reBlock.exec(html))) {
    const block = m[0];
    const isCap = /capitulo-card/i.test(block);
    const isPeli = /pelicula-card/i.test(block);
    const isAnime = /anime-card/i.test(block) || (!isCap && !isPeli);

    // href: onclick o <a class="card-link"
    let href = "";
    const onM = block.match(
      /onclick="window\.location\.href='(https?:\/\/verani\.me\/[^']+)'"/i
    );
    if (onM) href = onM[1];
    if (!href) {
      const aM = block.match(
        /<a[^>]+href="(https?:\/\/verani\.me\/[^"]+)"[^>]*class="[^"]*card-link/i
      ) || block.match(
        /class="[^"]*card-link[^"]*"[^>]*href="(https?:\/\/verani\.me\/[^"]+)"/i
      ) || block.match(/<a[^>]+href="(https?:\/\/verani\.me\/[^"]+)"/i);
      if (aM) href = aM[1];
    }
    if (!href) continue;
    href = href.replace(/&amp;/g, "&").split("#")[0].replace(/\/$/, "");

    // path relativo
    const pathM = href.match(/verani\.me\/(.+)$/i);
    if (!pathM) continue;
    let path = pathM[1].replace(/\/$/, "");
    if (!path) continue;

    // filtrar rutas de sitio
    const firstSeg = path.split("/")[0].toLowerCase();
    if (isSitePathSlug(firstSeg) && path.indexOf("/pelicula/") < 0 && firstSeg !== "pelicula")
      continue;

        // poster + título desde la MISMA card (orden attrs variable)
    let poster = "";
    let title = "";
    const imgTagM = block.match(/<img\b[^>]*>/i);
    if (imgTagM) {
      const tag = imgTagM[0];
      const srcM = tag.match(/\ssrc=["']([^"']+)["']/i);
      const altM = tag.match(/\salt=["']([^"']*)["']/i);
      if (srcM) poster = absUrl(srcM[1]);
      if (altM) title = decodeEntities(altM[1]);
    }
    if (!title) {
      const tM = block.match(
        /class=["'][^"']*card-title[^"']*["'][^>]*>([\s\S]*?)<\//i
      );
      if (tM) title = decodeEntities(stripTags(tM[1]));
    }
let kind = kindDefault;
    let ref = path;
    let quality = undefined;

    if (isCap || /\/capitulo-/i.test(path)) {
      // episodio → ref a la SERIE para episodes(); badge con nº
      const parts = path.split("/");
      const serie = parts[0];
      const capPart = parts[1] || "";
      const nM = capPart.match(/capitulo-(\d+)/i) || path.match(/ep(?:isodio)?[.-]?(\d+)/i);
      const num = nM ? parseInt(nM[1], 10) : 0;
      ref = serie;
      kind = "series";
      quality = num ? "Ep " + num : "Ep";
      if (!title) title = serie.replace(/-/g, " ");
      // si el alt es del episodio, preferir nombre serie del path si alt vacío
    } else if (isPeli || /\/pelicula\//i.test(path) || firstSeg === "pelicula") {
      kind = "movie";
      ref = path; // path completo
      if (!title) {
        const segs = path.split("/");
        title = segs[segs.length - 1].replace(/-/g, " ");
      }
    } else {
      kind = "series";
      ref = firstSeg; // slug serie
      if (!title) title = firstSeg.replace(/-/g, " ");
    }

    const id = ref;
    if (seen[id] && !isCap) continue;
    // en estrenos permitir varias series distintas; dedupe por serie
    if (seen[id] && isCap) continue;
    seen[id] = true;

    const item = {
      id: id,
      ref: ref,
      title: recortar(title || ref.replace(/-/g, " "), 120),
      poster: poster || undefined,
      kind: kind,
      genres: ["anime"],
    };
    if (quality) item.quality = quality;
    items.push(item);
    if (items.length >= limit) break;
  }

  // Fallback: cards solo con <a class="card-link"> envolviendo img
  if (items.length < 4) {
    const reA =
      /<a[^>]+href="(https?:\/\/verani\.me\/([^"]+))"([^>]*)>[\s\S]{0,800}?<img[^>]+src="([^"]+)"[^>]*(?:alt="([^"]*)")?/gi;
    while ((m = reA.exec(html))) {
      let path = m[2].replace(/\/$/, "").split("#")[0];
      const firstSeg = path.split("/")[0].toLowerCase();
      if (isSitePathSlug(firstSeg) && path.indexOf("pelicula") < 0) continue;
      let ref = path;
      let kind = kindDefault;
      if (/\/capitulo-/i.test(path)) {
        ref = path.split("/")[0];
        kind = "series";
      } else if (/pelicula/i.test(path)) {
        kind = "movie";
      } else {
        ref = firstSeg;
        kind = "series";
      }
      if (seen[ref]) continue;
      seen[ref] = true;
      items.push({
        id: ref,
        ref: ref,
        title: recortar(decodeEntities(m[5] || ref.replace(/-/g, " ")), 120),
        poster: absUrl(m[4]),
        kind: kind,
        genres: ["anime"],
      });
      if (items.length >= limit) break;
    }
  }
  return items;
}

function parseSectionCards(html, sectionClass) {
  if (!html || !sectionClass) return parseAnimeCards(html);
  const re = new RegExp(
    'class="[^"]*' +
      sectionClass.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&") +
      '[^"]*"[^>]*>([\\s\\S]*?)(?=<section|$)',
    "i"
  );
  const m = html.match(re);
  if (!m) return [];
  return parseAnimeCards(m[0]);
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
    // still se rellena después con el poster de la serie (evita carátulas cruzadas)
    eps.push({
      id: key,
      ref: key,
      title: recortar(label, 100),
      number: num || 0,
      url: url,
      series: slugSerie,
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

function isEmbedUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (/verani\.me|facebook\.com|twitter\.com|instagram\.com|google\.com/i.test(url))
    return false;
  return true;
}

function parseServers(html) {
  const servers = [];
  const seen = {};
  function add(url, label, idioma, id) {
    url = absUrl(url);
    if (!isEmbedUrl(url)) return;
    const key = url.split("?")[0].toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    servers.push({
      id: id || "s" + servers.length,
      url: url,
      label: decodeEntities(label || "Servidor " + (servers.length + 1)),
      idioma: decodeEntities(idioma || ""),
    });
  }
  // botones .servidor-tab con data-url
  const reBlock =
    /<(?:button|div|a|li|span)[^>]*data-url="(https?:\/\/[^"]+)"[^>]*>/gi;
  let m;
  while ((m = reBlock.exec(html))) {
    const tag = m[0];
    const labM = tag.match(/data-label="([^"]*)"/i);
    const idioM = tag.match(/data-idioma="([^"]*)"/i);
    const servM = tag.match(/data-servidor="([^"]*)"/i);
    add(
      m[1],
      labM && labM[1],
      idioM && idioM[1],
      servM && servM[1]
    );
  }
  if (servers.length === 0) {
    const re2 = /data-url="(https?:\/\/[^"]+)"/gi;
    while ((m = re2.exec(html))) add(m[1]);
  }
  if (servers.length === 0) {
    const reI = /<iframe[^>]+src="(https?:\/\/[^"]+)"/gi;
    while ((m = reI.exec(html))) add(m[1]);
  }
  return servers;
}

function hostFamily(url) {
  const h = String(url || "").toLowerCase();
  if (/voe\.sx|voe-network|jilliadesigns|reputationsheriff|goofy-banana|byselapuix/i.test(h))
    return "voe";
  if (/bysekoze|byse\.io|filemoon|byse/i.test(h)) return "byse";
  if (/mixdrop|miixdrop|mxdrop|mdbekjwqa|mxcontent\.net/i.test(h)) return "mixdrop";
  if (/doodstream|dood\.(wf|li|la|to|so)|d-s\.io|dsvplay/i.test(h)) return "dood";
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
    // prioritizar lo que se puede extraer sin browser
    if (prefer === "auto") {
      if (fam === "mixdrop") score += 40;
      else if (fam === "dood") score += 25;
      else if (fam === "voe") score += 15;
      else if (fam === "byse") score += 10;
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

// ---------------- extractores locales ----------------

function originDe(url) {
  const m = String(url || "").match(/^(https?:\/\/[^\/?#]+)/i);
  return m ? m[1] + "/" : HOST + "/";
}

function cleanMediaUrl(u) {
  if (!u) return null;
  u = String(u)
    .replace(/\\u0026/g, "&")
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&")
    .trim();
  if (u.indexOf("//") === 0) u = "https:" + u;
  if (!/^https?:\/\//i.test(u)) return null;
  if (/\/thumb|sprite|\.vtt|subtitle|previews?\//i.test(u) && !/\.m3u8|\.mp4/i.test(u))
    return null;
  return u;
}

function isVideoUrl(u) {
  if (!u) return false;
  if (/\.(m3u8|mp4)(\?|$)/i.test(u)) return true;
  if (/\/hls[23]?\//i.test(u) && /master\.(m3u8|txt)|index|playlist/i.test(u)) return true;
  if (/\/get_video\?/i.test(u)) return true;
  if (/mxcontent\.net\/v\d?\//i.test(u)) return true;
  return false;
}

function esStreamPrueba(url) {
  if (!url) return true;
  const u = String(url).toLowerCase();
  if (/preview|trailer|sample|demo|test[_-]?video|prueba|intro[_-]?clip|pre[_-]?roll|bumper/i.test(u))
    return true;
  if (/\.mp4(\?|$)/i.test(u) && /\/(ads?|promo|intro|test|sample|short)\//i.test(u))
    return true;
  // VOE a menudo mete un mp4 corto de prueba; el real es HLS
  if (/\.mp4(\?|$)/i.test(u) && /voe|banana|byselapuix|jilliadesigns/i.test(u))
    return true;
  return false;
}

/** Unpack Dean Edwards packer */
function unpackPacker(text) {
  if (!text) return "";
  let m = text.match(/}\('(.*)',(\d+),(\d+),'(.*)'\.split\('\|'\)/s);
  if (!m) m = text.match(/}\("(.*)",(\d+),(\d+),"(.*)"\.split\("\|"\)/s);
  if (!m) return "";
  const payload = m[1];
  const radix = parseInt(m[2], 10);
  const keywords = m[4].split("|");
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  function toIdx(token) {
    if (radix <= 36) {
      const n = parseInt(token, radix);
      return isNaN(n) ? -1 : n;
    }
    let idx = 0;
    for (let i = 0; i < token.length; i++) {
      const p = alphabet.indexOf(token.charAt(i));
      if (p < 0) return -1;
      idx = idx * radix + p;
    }
    return idx;
  }
  return payload.replace(/\b\w+\b/g, function (tok) {
    const i = toIdx(tok);
    if (i >= 0 && i < keywords.length && keywords[i]) return keywords[i];
    return tok;
  });
}

function findMediaInBody(body) {
  if (!body) return null;
  const patterns = [
    /(https?:\/\/[^"'\s\\<>]+\.m3u8[^"'\s\\<>]*)/i,
    /(https?:\/\/[^"'\s\\<>]+\.mp4[^"'\s\\<>]*)/i,
    /(?:file|src|source|url)\s*:\s*["'](https?:\/\/[^"']+\.(?:m3u8|mp4)[^"']*)["']/i,
    /["'](https?:\/\/[^"']+\/(?:master|playlist|index|hls)[^"']*\.m3u8[^"']*)["']/i,
    /<source[^>]+src=["'](https?:\/\/[^"']+)["']/i,
  ];
  for (let i = 0; i < patterns.length; i++) {
    const mm = body.match(patterns[i]);
    if (mm) {
      const u = cleanMediaUrl(mm[1]);
      if (u && isVideoUrl(u) && !esStreamPrueba(u)) return u;
    }
  }
  // packer → buscar de nuevo
  if (body.indexOf("eval(function") >= 0) {
    const un = unpackPacker(body);
    if (un && un !== body) {
      const again = findMediaInBody(un);
      if (again) return again;
    }
  }
  return null;
}

function extractMixdrop(body) {
  if (!body) return null;
  let src = body;
  if (body.indexOf("eval(function") >= 0) {
    const un = unpackPacker(body);
    if (un) src = un;
  }
  const m =
    src.match(/MDCore\.wurl\s*=\s*["']([^"']+)["']/i) ||
    src.match(/wurl\s*[:=]\s*["']([^"']+)["']/i);
  if (m) {
    let u = m[1].trim();
    if (u.indexOf("//") === 0) u = "https:" + u;
    u = cleanMediaUrl(u);
    if (u && isVideoUrl(u)) return u;
  }
  return findMediaInBody(src);
}

async function extractDood(body, pageUrl) {
  if (!body) return null;
  const m = body.match(/(\/pass_md5\/[^"'\s]+)/i);
  if (m) {
    let base = "https://d-s.io";
    const um = String(pageUrl || "").match(/^(https?:\/\/[^\/]+)/i);
    if (um) base = um[1];
    // dood: GET pass_md5 → token text, luego /get_video?token=
    try {
      const passUrl = base + m[1];
      const tokRes = await kino.fetch(passUrl, {
        headers: headers({ Referer: pageUrl || base + "/" }),
        timeoutMs: 8000,
      });
      if (tokRes && tokRes.ok) {
        let token = "";
        try {
          token = (tokRes.text() || "").trim();
        } catch (_) {}
        if (token && token.length > 5 && token.length < 200 && !/</.test(token)) {
          const media =
            base +
            "/get_video?token=" +
            encodeURIComponent(token) +
            "&expiry=" +
            Date.now();
          return media;
        }
      }
    } catch (e) {
      log("dood pass_md5", String(e && e.message ? e.message : e));
    }
  }
  const direct = body.match(/(https?:\/\/[^"'\s]+\/[^"'\s]*\.mp4[^"'\s]*)/i);
  if (direct) {
    const u = cleanMediaUrl(direct[1]);
    if (u && isVideoUrl(u)) return u;
  }
  return null;
}

async function resolverConKino(url, referer) {
  try {
    if (!kino.plugins || typeof kino.plugins.call !== "function") return null;
    const res = await kino.plugins.call("resolver", "resolve", {
      url: url,
      referer: referer || HOST + "/",
    });
    if (res && res.url) return res;
    if (res && res.streams && res.streams[0] && res.streams[0].url) {
      const s = res.streams[0];
      return {
        url: s.url,
        headers: s.headers || { Referer: originDe(url), "User-Agent": UA },
        mime: s.mime,
      };
    }
  } catch (e) {
    log("kino-resolver", String(e && e.message ? e.message : e));
  }
  return null;
}

async function captureEmbed(url, referer) {
  if (!kino.browser || typeof kino.browser.capture !== "function") return null;
  try {
    const cap = await kino.browser.capture(url, {
      timeoutMs: 16000,
      autoplay: true,
      match: "\\.m3u8|master\\.txt|/hls/|urlset|index-v1|\\.mp4|playlist|mxcontent",
      headers: {
        Referer: referer || HOST + "/",
        "User-Agent": UA,
      },
    });
    if (!cap) return null;
    const media = (cap.media || cap.streams || []).slice();
    if (cap.url) media.push({ url: cap.url, mime: cap.mime, headers: cap.headers });
    let best = null;
    let bestScore = -999;
    for (let i = 0; i < media.length; i++) {
      const it = media[i];
      const u = cleanMediaUrl(it && (it.url || it.src));
      if (!u || esStreamPrueba(u)) continue;
      let sc = 0;
      if (/\.m3u8|master\.txt|\/hls\//i.test(u)) sc += 50;
      if (/mxcontent\.net|voe-network|delivery-node/i.test(u)) sc += 30;
      if (/\.mp4(\?|$)/i.test(u)) sc += 10;
      if (sc > bestScore) {
        bestScore = sc;
        best = {
          url: u,
          headers: Object.assign(
            { Referer: originDe(url), "User-Agent": UA },
            it.headers || {}
          ),
          mime:
            it.mime ||
            (/\.m3u8/i.test(u) ? "application/x-mpegURL" : "video/mp4"),
        };
      }
    }
    return best;
  } catch (e) {
    log("browser.capture", String(e && e.message ? e.message : e));
  }
  return null;
}

async function resolverEmbed(url, referer, opts) {
  opts = opts || {};
  const allowBrowser = !!opts.allowBrowser;
  const fam = hostFamily(url);

  if (/\.(m3u8|mp4)(\?|$)/i.test(url)) {
    return {
      url: url,
      headers: { Referer: referer || HOST + "/", "User-Agent": UA },
      mime: /\.m3u8/i.test(url) ? "application/x-mpegURL" : "video/mp4",
    };
  }

  // 1) kino-resolver si existe
  const via = await resolverConKino(url, referer);
  if (via && via.url && !esStreamPrueba(via.url)) {
    return {
      url: via.url,
      headers: via.headers || { Referer: originDe(url), "User-Agent": UA },
      mime: via.mime || (/\.m3u8/i.test(via.url) ? "application/x-mpegURL" : "video/mp4"),
    };
  }

  // 2) HTML local del embed
  const html = await bajarTextoSuave(url, {
    headers: { Referer: referer || HOST + "/" },
    timeoutMs: 9000,
    allowBrowser: false,
  });
  if (html) {
    let media = null;
    if (fam === "mixdrop") media = extractMixdrop(html);
    else if (fam === "dood") media = await extractDood(html, url);
    else media = findMediaInBody(html);
    // filemoon/byse packed
    if (!media && (fam === "byse" || /eval\(function/.test(html))) {
      media = extractMixdrop(html) || findMediaInBody(html);
    }
    if (media && !esStreamPrueba(media)) {
      return {
        url: media,
        headers: {
          Referer: originDe(url),
          "User-Agent": UA,
        },
        mime: /\.m3u8/i.test(media) ? "application/x-mpegURL" : "video/mp4",
      };
    }
  }

  // 3) browser.capture solo si se permite (play real)
  if (allowBrowser) {
    const cap = await captureEmbed(url, referer);
    if (cap && cap.url) return cap;
  }

  return null;
}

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

  // Como en verani.me: Últimos Animes | Estrenos Semanales | Últimas Películas
  let recientes = parseSectionCards(html, "animes-section");
  if (!recientes.length) recientes = parseAnimeCards(html, { limit: MAX_HOME });
  recientes = recientes.filter(function (it) {
    return it.kind !== "movie" && !/\/capitulo-/i.test(it.ref);
  }).slice(0, MAX_HOME);

  let estrenos = parseSectionCards(html, "capitulos-section");
  if (!estrenos.length) {
    // fallback: enlaces a capitulo en portada
    estrenos = parseAnimeCards(html, { limit: 24 }).filter(function (it) {
      return it.quality;
    });
  }
  estrenos = estrenos.slice(0, 20);

  let pelis = parseSectionCards(html, "peliculas-section");
  if (!pelis.length) {
    try {
      const htmlP = await bajarTextoSuave(HOST + "/peliculas/", { timeoutMs: 12000 });
      if (htmlP) pelis = parseAnimeCards(htmlP, { kind: "movie", limit: 16 });
    } catch (_) {}
  }
  pelis = pelis.slice(0, 16).map(function (p) {
    p.kind = "movie";
    return p;
  });

  const rows = [];
  if (recientes.length) {
    rows.push({
      id: "ultimos-animes",
      title: "Últimos animes",
      items: recientes,
      ref: "animes",
      genre: "anime",
    });
  }
  if (estrenos.length) {
    rows.push({
      id: "estrenos-semanales",
      title: "Estrenos semanales",
      items: estrenos,
      ref: "proximos-capitulos",
      genre: "anime",
    });
  }
  if (pelis.length) {
    rows.push({
      id: "ultimas-peliculas",
      title: "Últimas películas",
      items: pelis,
      ref: "peliculas",
      genre: "anime",
    });
  }
  return rows;
}

export async function browse(ref, cursor) {
  await null;
  let path = String(ref || "").replace(/^\/+/, "");
  if (!path || path === "home") path = "animes";
  if (path === "dir-recientes" || path === "ultimos-animes") path = "animes";
  if (path === "estrenos-semanales") path = "proximos-capitulos";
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
    // WordPress a veces usa /page/N/ o ?page=
    if (/\/animes\/?$/i.test(url) || /\/peliculas\/?$/i.test(url)) {
      url = url.replace(/\/?$/, "/") + "page/" + page + "/";
    } else {
      url += (url.indexOf("?") >= 0 ? "&" : "?") + "paged=" + page;
    }
  }
  const html = await bajarTexto(url, { timeoutMs: 12000 });
  const kind = /pelicul/i.test(path) ? "movie" : "series";
  const items = parseAnimeCards(html, { kind: kind, limit: MAX_BROWSE });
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
      // misma carátula de la serie para todos los caps (TMDB del sitio)
      still: poster || undefined,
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
  let forceIdx = -1;
  let path = String(ref || "")
    .replace(/^https?:\/\/verani\.me\//i, "")
    .replace(/^\/+/, "");
  if (path.indexOf("|") >= 0) {
    const pp = path.split("|");
    path = pp[0];
    forceIdx = parseInt(pp[1], 10);
    if (isNaN(forceIdx)) forceIdx = -1;
  }
  if (!path) throw kino.error("invalid", "ref vacío");

  const cacheKey = streamCacheKey(path, "auto");
  if (streamCacheEnabled()) {
    const hit = readStreamCache(cacheKey);
    if (hit && hit.url) {
      return {
        url: hit.url,
        headers: hit.headers || { Referer: HOST + "/", "User-Agent": UA },
        mime: /\.m3u8/i.test(hit.url) ? "application/x-mpegURL" : "video/mp4",
        expiresInSeconds: Math.max(
          30,
          (hit.ttlS || streamCacheTtlSec()) - (Date.now() - hit.ts) / 1000
        ),
      };
    }
  }

  let pageUrl = path;
  if (path.indexOf("http") !== 0) {
    if (path.indexOf("/") >= 0) {
      pageUrl = HOST + "/" + path.replace(/\/$/, "") + "/";
    } else {
      throw kino.error("invalid", "Se necesita un episodio concreto", {
        userMessage: "Abre un capítulo concreto para reproducir.",
      });
    }
  }

  let html = await bajarTextoSuave(pageUrl, { timeoutMs: 14000 });
  if (!html && /capitulo-/i.test(path)) {
    const parts = path.split("/");
    if (parts.length >= 2) {
      const nM = parts[1].match(/capitulo-(\d+)/i);
      if (nM) {
        const serieHtml = await bajarTexto(HOST + "/" + parts[0] + "/", {
          timeoutMs: 14000,
        });
        const eps = parseEpisodeLinks(serieHtml, parts[0]);
        const want = parseInt(nM[1], 10);
        const found = eps.find(function (e) {
          return e.number === want;
        });
        if (found && found.url) {
          pageUrl = found.url.endsWith("/") ? found.url : found.url + "/";
          html = await bajarTexto(pageUrl, { timeoutMs: 14000 });
        }
      }
    }
  }
  if (!html) {
    throw kino.error("unavailable", "No se pudo cargar el capítulo");
  }

  let servers = rankServers(parseServers(html));
  if (forceIdx >= 0 && forceIdx < servers.length) {
    const picked = servers[forceIdx];
    servers = [picked].concat(servers.filter(function (_, i) { return i !== forceIdx; }));
  }
  if (servers.length === 0) {
    throw kino.error("unavailable", "Sin servidores en la página", {
      userMessage: "No hay servidores disponibles para este capítulo.",
    });
  }

  // 1) Rápido: solo extractores locales / kino-resolver (sin capture)
  let stream = null;
  let usedIdx = -1;
  const maxRapido = Math.min(servers.length, 5);
  for (let i = 0; i < maxRapido; i++) {
    try {
      stream = await resolverEmbed(servers[i].url, pageUrl, {
        allowBrowser: false,
      });
      if (stream && stream.url) {
        usedIdx = i;
        break;
      }
    } catch (e) {
      log("resolve try", servers[i].label, String(e && e.message ? e.message : e));
    }
  }

  // 2) Una sola captura de browser en el mejor candidato restante
  if (!stream) {
    for (let i = 0; i < Math.min(servers.length, 3); i++) {
      try {
        stream = await resolverEmbed(servers[i].url, pageUrl, {
          allowBrowser: true,
        });
        if (stream && stream.url) {
          usedIdx = i;
          break;
        }
      } catch (e) {
        log("resolve capture", servers[i].label, String(e && e.message ? e.message : e));
      }
    }
  }

  if (!stream || !stream.url) {
    throw kino.error("unavailable", "No se pudo obtener el stream", {
      userMessage:
        "No se pudo reproducir este servidor. Prueba otro en Ajustes (MixDrop suele ir mejor) o instala kino-resolver.",
    });
  }

  const alternatives = [];
  for (let j = 0; j < servers.length && alternatives.length < 5; j++) {
    if (j === usedIdx) continue;
    alternatives.push({
      label:
        (servers[j].label || "Servidor") +
        (servers[j].idioma ? " · " + servers[j].idioma : ""),
      ref: path + "|" + j,
    });
  }

  if (streamCacheEnabled()) {
    writeStreamCache(cacheKey, stream.url, stream.headers, streamCacheTtlSec());
  }

  const out = {
    url: stream.url,
    headers: stream.headers || {
      Referer: pageUrl,
      "User-Agent": UA,
    },
    mime:
      stream.mime ||
      (/\.m3u8/i.test(stream.url) ? "application/x-mpegURL" : "video/mp4"),
    label: (servers[usedIdx] && servers[usedIdx].label) || undefined,
    expiresInSeconds: streamCacheTtlSec(),
  };
  if (alternatives.length) out.alternatives = alternatives;
  return out;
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

async function scrFetchPath(path, kind) {
  const url = absUrl(path);
  const html = await bajarTexto(url, { timeoutMs: 14000 });
  return parseAnimeCards(html, {
    kind: kind || (/pelicul/i.test(path) ? "movie" : "series"),
    limit: MAX_BROWSE,
  });
}

async function scrLoadInicio() {
  // Misma estructura que la web: 3 rieles desde la portada
  const html = await bajarTexto(HOST + "/", { timeoutMs: 16000 });
  let rec = parseSectionCards(html, "animes-section");
  if (!rec.length) rec = parseAnimeCards(html, { limit: MAX_HOME });
  rec = rec.filter(function (it) {
    return !it.quality && it.kind !== "movie";
  }).slice(0, MAX_HOME);

  let estrenos = parseSectionCards(html, "capitulos-section").slice(0, 20);

  let pelis = parseSectionCards(html, "peliculas-section");
  if (!pelis.length) {
    try {
      pelis = await scrFetchPath("/peliculas/", "movie");
    } catch (_) {
      pelis = [];
    }
  }
  pelis = pelis.slice(0, 16);

  return {
    rails: [
      {
        id: "ultimos-animes",
        title: "Últimos animes",
        titleEn: "Latest anime",
        items: rec,
        ref: "animes",
      },
      {
        id: "estrenos-semanales",
        title: "Estrenos semanales",
        titleEn: "Weekly releases",
        items: estrenos,
        ref: "proximos-capitulos",
      },
      {
        id: "ultimas-peliculas",
        title: "Últimas películas",
        titleEn: "Latest movies",
        items: pelis,
        ref: "peliculas",
      },
    ],
  };
}

async function scrLoadList(path, kind) {
  const items = await scrFetchPath(path, kind);
  return { items: items };
}

async function scrEnsure(key, force) {
  if (!force && scrMemo.has(key)) return scrMemo.get(key);
  let data;
  try {
    if (key === "inicio") data = await scrLoadInicio();
    else if (key === "animes") data = await scrLoadList("/animes/", "series");
    else if (key === "peliculas") data = await scrLoadList("/peliculas/", "movie");
    else if (key === "emision")
      data = await scrLoadList("/proximos-capitulos/", "series");
    else if (key.indexOf("genre:") === 0) {
      const id = key.slice(6);
      const g = SCR_GENRES.find(function (x) {
        return x.id === id;
      });
      data = await scrLoadList(g ? g.path : "/animes/", "series");
    } else data = { items: [] };
  } catch (err) {
    log("scrEnsure", key, String(err && err.message ? err.message : err));
    throw err;
  }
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
    const key = tab;
    if (tab !== "generos" && !scrMemo.has(key)) {
      try {
        await scrEnsure(key, false);
      } catch (err) {
        const failed = Object.assign({}, st.failed || {});
        failed[key] = true;
        return {
          state: { tab: tab, genreView: null, failed: failed, v: Date.now() },
          toast: lang === "en" ? "Could not load" : "No se pudo cargar",
        };
      }
    }
    return { state: { tab: tab, genreView: null, v: Date.now() } };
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
