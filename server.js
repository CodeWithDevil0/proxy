const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const express = require("express");
const cors = require("cors");
const { Transform } = require("stream");
const Unblocker = require("unblocker");
const { registerMailRoutes } = require("./mail");
const { registerChatRoutes } = require("./chat");
const { httpAgent, httpsAgent } = require("./private-net");
const { scramjetPath } = require("@mercuryworkshop/scramjet/path");
const { controllerPath } = require("@mercuryworkshop/scramjet-controller/path");
const { server: wisp } = require("@mercuryworkshop/wisp-js/server");

// dist/ du transport. On ne peut pas se contenter de
// path.dirname(require.resolve(pkg)) : certains paquets déclarent une condition
// d'export "node" qui renvoie lib/index.cjs, pas dist/. On remonte donc à la
// racine du paquet depuis le point d'entrée résolu, puis on descend dans dist/.
function packageDistDir(pkg) {
  const entry = require.resolve(pkg);
  const marker = path.sep + pkg.split("/").join(path.sep) + path.sep;
  const at = entry.lastIndexOf(marker);
  const root = at === -1 ? path.dirname(entry) : entry.slice(0, at + marker.length);
  return path.join(root, "dist");
}

const epoxyPath = packageDistDir("@mercuryworkshop/epoxy-transport");

const app = express();
const PORT = process.env.PORT || 3000;
// Vide = toutes les interfaces (Render). Sur le VPS : 127.0.0.1, derrière Caddy.
const HOST = (process.env.HOST || "").trim() || undefined;

// Derrière le reverse proxy de Render (TLS terminé à la frontière), le serveur Node
// reçoit du HTTP : sans cela, unblocker génère des redirections en "http://" ce qui
// déclenche un Mixed Content bloqué par le navigateur (chargement infini dans l'iframe).
// Avec "trust proxy", req.protocol lit X-Forwarded-Proto et renvoie "https".
app.set("trust proxy", true);

// ============================================================================
// Deux chemins de proxy cohabitent :
//
// 1. /~/sj/<controllerId>/<frameId>/<url>  — Scramjet.
//    Le Service Worker du navigateur intercepte chaque requête de la page
//    (fetch, XHR, WebSocket, segments MediaSource, workers) et la fait passer
//    par le transport epoxy -> WebSocket Wisp -> relais TCP ici.
//    C'est le seul des deux qui tient les sites qui fabriquent leurs URL à
//    l'exécution (YouTube, Twitch) : rien n'est deviné depuis le HTML.
//    Le préfixe est généré à l'exécution par le Controller côté page ; le
//    serveur n'a qu'à servir les bundles et à ne pas marcher sur le préfixe.
//
// 2. /<chemin>?__cpo=<base64url(origin)> et /proxy/<url>  — unblocker.
//    Réécriture de texte côté serveur. Conservé pour les pages statiques et
//    les liens déjà partagés ; incapable de suivre les URL dynamiques.
// ============================================================================

const CPO = "__cpo";
const CPA = "__cpa";
const HTML_TYPES = ["text/html", "application/xml+xhtml", "application/xhtml+xml"];

// Chemins qui appartiennent au serveur ou à Scramjet : jamais réécrits vers
// un site distant par le middleware path-based.
const RESERVED_PREFIXES = ["/~/sj/", "/scramjet/", "/controller/", "/epoxy/", "/wisp", "/_site/", "/api/"];
const RESERVED_EXACT = [
  "/sw.js",
  "/proxy-client.js",
  "/health",
  "/favicon.ico",
  "/ads.txt",
  "/robots.txt",
  "/sitemap.xml",
  "/mail",
  "/mail/",
];

// ---------------------------------------------------------------------------
// Google AdSense — activé uniquement si les variables d'environnement sont
// présentes et bien formées. Les annonces ne sont posées que sur l'interface,
// jamais injectées dans les pages proxifiées.
//   ADSENSE_CLIENT = ca-pub-XXXXXXXXXXXXXXXX  (identifiant éditeur)
//   ADSENSE_SLOT   = 1234567890               (bloc d'annonces, optionnel)
// Sans ADSENSE_SLOT, seul le script est chargé : les annonces automatiques se
// règlent alors depuis la console AdSense.
// ---------------------------------------------------------------------------
function readEnvMatching(name, re) {
  const raw = (process.env[name] || "").trim();
  if (!raw) return "";
  if (re.test(raw)) return raw;
  console.warn(`${name} ignoré : format invalide (${raw})`);
  return "";
}

const ADSENSE_CLIENT = readEnvMatching("ADSENSE_CLIENT", /^ca-pub-\d{10,20}$/);
const ADSENSE_SLOT = ADSENSE_CLIENT ? readEnvMatching("ADSENSE_SLOT", /^\d{5,20}$/) : "";
// Domaine canonique utilisé par les moteurs de recherche. On évite de le
// déduire de l'en-tête Host, qui peut varier selon le domaine ou le proxy.
const CANONICAL_ORIGIN =
  readEnvMatching("PUBLIC_SITE_URL", /^https:\/\/[a-z0-9.-]+$/i) || "https://aproxy.art";

function adsenseHead() {
  if (!ADSENSE_CLIENT) return "";
  return (
    `<meta name="google-adsense-account" content="${ADSENSE_CLIENT}" />\n` +
    `  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}" crossorigin="anonymous"></script>`
  );
}

function adsenseSlot() {
  if (!ADSENSE_CLIENT || !ADSENSE_SLOT) return "";
  return (
    `<div class="ad-slot">\n` +
    `      <ins class="adsbygoogle" style="display:block" data-ad-client="${ADSENSE_CLIENT}" data-ad-slot="${ADSENSE_SLOT}" data-ad-format="auto" data-full-width-responsive="true"></ins>\n` +
    `      <script>(adsbygoogle = window.adsbygoogle || []).push({});</script>\n` +
    `    </div>`
  );
}

// ---------------------------------------------------------------------------
// Adsterra — zones de l'éditeur aproxy.art (codes publics, visibles dans les
// pages). Chargées d'office, sans bandeau de consentement ; le placement est
// dans public/_site/ads.js.
//   - bannières : une iframe par bannière (/_site/slot/<taille>), car le code
//     Adsterra lit la globale atOptions ; isolées, elles ne se mélangent pas ;
//   - native    : iframe /_site/slot/native, qui envoie sa hauteur à la page ;
//   - toutes ces iframes sont en sandbox (attribut dans ads.js, en-tête CSP sur
//     la route) : une annonce ne peut pas remplacer la page d'aproxy ;
//   - lien direct (Smartlink) : ouvert dans un nouvel onglet au clic sur
//     « Créer une adresse » de /mail, et nulle part ailleurs. Le script
//     popunder d'Adsterra n'est plus chargé : il pose un calque transparent
//     sur toute la page et s'ouvrait au premier clic, où qu'il soit.
// Jamais dans les pages proxifiées. ADS=off désactive tout.
// ---------------------------------------------------------------------------
const ADS_ENABLED = (process.env.ADS || "").trim().toLowerCase() !== "off";

// URL du Smartlink Adsterra (Direct Link), https obligatoire ; vide = aucun onglet.
function readDirectLink() {
  const raw = (process.env.ADS_DIRECT_LINK || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol === "https:") return url.href;
  } catch (e) {}
  console.warn("ADS_DIRECT_LINK ignorée : URL https attendue.");
  return "";
}

const ADSTERRA = {
  native: {
    src: "https://bauval.org/21/74cf40fb12dd201e6f961044a0191eec",
    container: "container-74cf40fb12dd201e6f961044a0191eec",
  },
  directLink: readDirectLink(),
  bannerScript: "https://bauval.org/22/",
  banners: {
    "728x90": { key: "456616ac1206de6fdb9b0507ec312da8", width: 728, height: 90 },
    "320x50": { key: "f952aee3a14504586f1e865542039250", width: 320, height: 50 },
    "300x250": { key: "540a1bf83665f6f7c7b4c7b3e6ccb809", width: 300, height: 250 },
    "160x600": { key: "7599649819af71d50e30722dae597dbc", width: 160, height: 600 },
  },
};

// Config lue par ads.js, posée dans <head> de chaque page du site.
function adsHead(file) {
  if (!ADS_ENABLED) return "";
  const cfg = {
    v: ASSET_VERSION,
    native: true,
    directLink: file === "mail.html" ? ADSTERRA.directLink : "",
    banners: Object.keys(ADSTERRA.banners),
  };
  return (
    `<script>window.APROXY_ADS = ${JSON.stringify(cfg).replace(/</g, "\\u003c")};</script>\n` +
    `  <script src="/_site/ads.js?v=${ASSET_VERSION}" defer></script>`
  );
}

// Mêmes droits que SANDBOX et BANNER_SANDBOX dans ads.js : jamais de navigation
// de la page parente ; allow-same-origin pour les bannières seulement.
const AD_SANDBOX_CSP = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox";

// Page servie dans l'iframe d'une annonce : le code Adsterra d'origine, seul.
// <base target="_blank"> : un lien sans cible s'ouvre dans un nouvel onglet ; le
// script force les autres cibles (_top serait bloqué par le sandbox).
const AD_LINKS_BLANK =
  `<script>addEventListener("click", function (e) {` +
  `var a = e.target.closest && e.target.closest("a[target]");` +
  `if (a) a.target = "_blank";` +
  `}, true);</script>\n`;

// Sans allow-same-origin, lire document.cookie ou localStorage lève une
// SecurityError, et le script du bloc natif s'arrête avant de demander ses
// annonces. On les remplace par un stockage en mémoire, perdu avec la page.
function adMemoryStorage() {
  function blocked(read) {
    try {
      read();
      return false;
    } catch (e) {
      return true;
    }
  }
  if (blocked(() => document.cookie)) {
    const jar = new Map();
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: () => Array.from(jar, ([name, value]) => name + "=" + value).join("; "),
      set: (line) => {
        const parts = String(line).split(";");
        const eq = parts[0].indexOf("=");
        if (eq < 1) return;
        const name = parts[0].slice(0, eq).trim();
        const attrs = parts.slice(1).join(";");
        const maxAge = /max-age\s*=\s*(-?\d+)/i.exec(attrs);
        const expires = /expires\s*=\s*([^;]+)/i.exec(attrs);
        const expired = maxAge ? Number(maxAge[1]) <= 0 : expires && Date.parse(expires[1]) <= Date.now();
        if (expired) jar.delete(name);
        else jar.set(name, parts[0].slice(eq + 1).trim());
      },
    });
  }
  ["localStorage", "sessionStorage"].forEach((name) => {
    if (!blocked(() => window[name])) return;
    const items = new Map();
    const storage = {
      getItem: (key) => (items.has(String(key)) ? items.get(String(key)) : null),
      setItem: (key, value) => void items.set(String(key), String(value)),
      removeItem: (key) => void items.delete(String(key)),
      clear: () => items.clear(),
      key: (index) => Array.from(items.keys())[index] ?? null,
      get length() {
        return items.size;
      },
    };
    Object.defineProperty(window, name, { configurable: true, value: storage });
  });
}
const AD_MEMORY_STORAGE = `<script>(${adMemoryStorage})();</script>\n`;

function adSlotPage(body, css) {
  return (
    `<!DOCTYPE html>\n<html><head><meta charset="utf-8" /><meta name="robots" content="noindex" />` +
    `<base target="_blank" />` +
    `<style>html,body{margin:0;padding:0;overflow:hidden;background:transparent}${css || ""}</style></head><body>\n` +
    `${AD_MEMORY_STORAGE}${AD_LINKS_BLANK}${body}</body></html>\n`
  );
}

function adsterraSlotPage(banner) {
  const options = JSON.stringify({
    key: banner.key,
    format: "iframe",
    height: banner.height,
    width: banner.width,
    params: {},
  });
  return adSlotPage(
    `<script>atOptions = ${options};</script>\n` +
      `<script data-cfasync="false" src="${ADSTERRA.bannerScript}${banner.key}"></script>\n`
  );
}

function adsterraNativePage() {
  const { src, container } = ADSTERRA.native;
  return adSlotPage(
    `<div id="${container}"></div>\n` +
      // Minuterie en plus : un ResizeObserver peut rester muet hors écran.
      `<script>(function () {var last = -1;function send() {` +
      `var h = document.body.offsetHeight;if (h === last) return;last = h;` +
      `parent.postMessage({ apxAdHeight: h }, "*");}` +
      `new ResizeObserver(send).observe(document.body);setInterval(send, 1000);})();</script>\n` +
      `<script async data-cfasync="false" src="${src}"></script>\n`,
    "body{color:#f4f4f5;font-family:system-ui,sans-serif}"
  );
}

// ---------------------------------------------------------------------------
// Pages du site (views/) : rendues côté serveur pour insérer l'en-tête, le pied
// de page, les balises AdSense et les informations légales.
//   SITE_OWNER      = nom de l'éditeur (mentions légales, confidentialité)
//   SITE_CONTACT    = adresse e-mail de contact
//   SITE_SOURCE_URL = URL publique du code source (optionnel ; sans elle, les
//                     pages proposent le code source sur demande par e-mail)
// Les variables d'environnement remplacent les valeurs par défaut ci-dessous.
// ---------------------------------------------------------------------------
const DEFAULT_OWNER = "Deuxvilles";
const DEFAULT_CONTACT = "contact@aproxy.art";
const DEFAULT_SOURCE_URL = "";

const SITE_OWNER = ((process.env.SITE_OWNER || "").trim() || DEFAULT_OWNER).slice(0, 120);
const SITE_CONTACT =
  readEnvMatching("SITE_CONTACT", /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i) || DEFAULT_CONTACT;
const SITE_SOURCE_URL =
  readEnvMatching("SITE_SOURCE_URL", /^https:\/\/[^\s<>"']+$/i) || DEFAULT_SOURCE_URL;

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

function todo(variable) {
  return `<span class="todo">à compléter (variable ${variable})</span>`;
}

const VIEWS_DIR = path.join(__dirname, "views");
const PAGES = {
  "/": "index.html",
  "/index.html": "index.html",
  "/mail": "mail.html",
  "/chat": "chat.html",
  "/checker": "checker.html",
  "/game": "game.html",
  "/guide": "guide.html",
  "/about": "about.html",
  "/a-propos": "a-propos.html",
  "/conditions": "conditions.html",
  "/confidentialite": "confidentialite.html",
  "/mentions-legales": "mentions-legales.html",
};
const SITEMAP_PATHS = ["/", "/chat", "/checker", "/guide", "/a-propos", "/conditions", "/confidentialite", "/mentions-legales"];

function readView(rel) {
  return fs.promises.readFile(path.join(VIEWS_DIR, rel), "utf8");
}

async function renderView(file) {
  const [page, header, footer] = await Promise.all([
    readView(file),
    readView("partials/header.html"),
    readView("partials/footer.html"),
  ]);
  const vars = {
    ADSENSE_HEAD: adsenseHead(),
    ADSENSE_SLOT: adsenseSlot(),
    ADS_HEAD: adsHead(file),
    SITE_OWNER: SITE_OWNER ? escapeHtml(SITE_OWNER) : todo("SITE_OWNER"),
    SITE_CONTACT: SITE_CONTACT
      ? `<a href="mailto:${escapeHtml(SITE_CONTACT)}">${escapeHtml(SITE_CONTACT)}</a>`
      : todo("SITE_CONTACT"),
    SITE_SOURCE: SITE_SOURCE_URL
      ? `ici : <a href="${escapeHtml(SITE_SOURCE_URL)}" rel="noopener">${escapeHtml(SITE_SOURCE_URL)}</a>`
      : `gratuitement sur simple demande à <a href="mailto:${escapeHtml(SITE_CONTACT)}">${escapeHtml(SITE_CONTACT)}</a>`,
    FOOTER_SOURCE: SITE_SOURCE_URL
      ? `<a href="${escapeHtml(SITE_SOURCE_URL)}" rel="noopener">Code source</a>`
      : "",
    YEAR: String(new Date().getFullYear()),
    ASSET_V: ASSET_VERSION,
  };
  return page
    .replace("<!--SITE_HEADER-->", header)
    .replace("<!--SITE_FOOTER-->", footer)
    .replace(
      /<!--(ADSENSE_HEAD|ADSENSE_SLOT|ADS_HEAD|SITE_OWNER|SITE_CONTACT|SITE_SOURCE|FOOTER_SOURCE|YEAR|ASSET_V)-->/g,
      (m, k) => vars[k]
    );
}

// Empreinte des fichiers de public/ référencés par les pages (?v=...), calculée
// au démarrage : elle change dès qu'un de ces fichiers change.
function computeAssetVersion() {
  const h = crypto.createHash("sha1");
  for (const f of [
    "_site/site.css",
    "_site/motion.js",
    "_site/globe.js",
    "_site/favicon.svg",
    "_site/favicon-32x32.png",
    "_site/logotext.png",
    "_site/logo-mark.png",
    "_site/ads.js",
    "_site/projets/aproxy.webp",
    "_site/projets/chess.webp",
    "proxy-client.js",
    "mail-client.js",
    "chat-client.js",
    "checker-client.js",
    "chess-extension.js",
    "extensions/chess/chess.global.js",
    "extensions/chess/logic.js",
    "extensions/chess/overlay.js",
    "extensions/chess/content.js",
    "extensions/chess/popup.js",
  ]) {
    try {
      h.update(fs.readFileSync(path.join(__dirname, "public", f)));
    } catch (e) {
      h.update(f);
    }
  }
  return h.digest("hex").slice(0, 10);
}
const ASSET_VERSION = computeAssetVersion();

function sendView(req, res, next) {
  const file = PAGES[req.path.replace(/\/+$/, "") || "/"];
  if (!file) return next();
  renderView(file)
    .then((html) => {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Vary", "Accept-Encoding");
      const enc = pickEncoding(req);
      if (!enc) return res.send(html);
      res.setHeader("Content-Encoding", enc);
      res.end(
        enc === "br"
          ? zlib.brotliCompressSync(html, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
          : zlib.gzipSync(html, { level: 6 })
      );
    })
    .catch(next);
}

// ---------------------------------------------------------------------------
// Fichiers statiques compressés (brotli ou gzip selon le navigateur).
// Chaque fichier n'est compressé qu'une fois puis gardé en mémoire ; la clé
// contient la date de modification, donc un fichier changé est recompressé.
// Scramjet + epoxy pèsent environ 3 Mo bruts, bien moins une fois compressés.
// ---------------------------------------------------------------------------
const MIME = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};
const COMPRESS_MIN_BYTES = 1024;
// Formats déjà compressés : brotli/gzip n'y gagnent rien.
const NO_COMPRESS = new Set([".png", ".webp", ".jpg"]);
const COMPRESSED_CACHE_MAX = 48 * 1024 * 1024;
const compressedCache = new Map(); // clé -> Promise<Buffer>
let compressedBytes = 0;

function pickEncoding(req) {
  const ae = String(req.headers["accept-encoding"] || "");
  if (/\bbr\b/.test(ae)) return "br";
  if (/\bgzip\b/.test(ae)) return "gzip";
  return "";
}

function compressBuffer(buf, enc) {
  return new Promise((resolve, reject) => {
    const done = (err, out) => (err ? reject(err) : resolve(out));
    if (enc === "br") {
      zlib.brotliCompress(
        buf,
        {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
          },
        },
        done
      );
    } else {
      zlib.gzip(buf, { level: 9 }, done);
    }
  });
}

function getCompressed(file, stat, enc) {
  const key = `${file}|${enc}|${stat.mtimeMs}|${stat.size}`;
  let entry = compressedCache.get(key);
  if (entry) return entry;
  entry = fs.promises
    .readFile(file)
    .then((buf) => compressBuffer(buf, enc))
    .then((out) => {
      compressedBytes += out.length;
      if (compressedBytes > COMPRESSED_CACHE_MAX) {
        compressedCache.clear();
        compressedBytes = out.length;
        compressedCache.set(key, entry);
      }
      return out;
    });
  entry.catch(() => compressedCache.delete(key));
  compressedCache.set(key, entry);
  return entry;
}

// Remplace express.static pour les types listés dans MIME ; tout autre fichier
// passe au middleware suivant.
function serveStatic(rootDir, cacheControl) {
  const root = path.resolve(rootDir);
  return (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    let rel;
    try {
      rel = decodeURIComponent(req.path);
    } catch (e) {
      return next();
    }
    const file = path.resolve(root, "." + rel);
    if (!file.startsWith(root + path.sep)) return next();
    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext];
    if (!type) return next();
    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) return next();
      const enc = stat.size >= COMPRESS_MIN_BYTES && !NO_COMPRESS.has(ext) ? pickEncoding(req) : "";
      const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}${enc ? "-" + enc : ""}"`;
      res.setHeader("Content-Type", type);
      res.setHeader("Cache-Control", cacheControl(req));
      res.setHeader("ETag", etag);
      res.setHeader("Vary", "Accept-Encoding");
      if (req.headers["if-none-match"] === etag) {
        res.statusCode = 304;
        return res.end();
      }
      if (!enc) {
        res.setHeader("Content-Length", stat.size);
        if (req.method === "HEAD") return res.end();
        return fs.createReadStream(file).on("error", next).pipe(res);
      }
      getCompressed(file, stat, enc)
        .then((buf) => {
          res.setHeader("Content-Encoding", enc);
          res.setHeader("Content-Length", buf.length);
          if (req.method === "HEAD") return res.end();
          res.end(buf);
        })
        .catch(next);
    });
  };
}

// ---------------------------------------------------------------------------
// Anti-veille Render : l'offre gratuite arrête le service après 15 min sans
// requête entrante. Le serveur appelle sa propre URL publique à intervalle
// régulier ; la requête repasse par la frontière de Render et compte comme du
// trafic entrant.
//   RENDER_EXTERNAL_URL    = fourni automatiquement par Render
//   KEEPALIVE_URL          = autre adresse de base (optionnel)
//   KEEPALIVE_INTERVAL_MIN = 1 à 14, défaut 3
//   KEEPALIVE=off          = désactive
// En local, sans ces variables, rien n'est lancé.
// ---------------------------------------------------------------------------
function startKeepAlive() {
  if ((process.env.KEEPALIVE || "").trim().toLowerCase() === "off") return "désactivé (KEEPALIVE=off)";
  const base = (process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+/i.test(base)) return "inactif (pas de RENDER_EXTERNAL_URL)";
  const wanted = Number(process.env.KEEPALIVE_INTERVAL_MIN);
  const minutes = Number.isFinite(wanted) && wanted >= 1 && wanted <= 14 ? wanted : 3;
  const target = base + "/health";
  const ping = () => {
    fetch(target, { headers: { "user-agent": "aproxy-keepalive" }, signal: AbortSignal.timeout(20000) })
      .then((r) => {
        if (!r.ok) console.warn(`keep-alive : ${target} → HTTP ${r.status}`);
      })
      .catch((e) => console.warn(`keep-alive : ${target} → ${e.message}`));
  };
  setInterval(ping, minutes * 60 * 1000).unref();
  return `${target} toutes les ${minutes} min`;
}

function isReservedPath(pathname) {
  for (let i = 0; i < RESERVED_PREFIXES.length; i++) {
    if (pathname.indexOf(RESERVED_PREFIXES[i]) === 0) return true;
  }
  for (let i = 0; i < RESERVED_EXACT.length; i++) {
    if (pathname === RESERVED_EXACT[i]) return true;
  }
  return false;
}

function encodeCpo(origin) {
  return Buffer.from(origin, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeCpo(str) {
  try {
    let s = String(str).replace(/ /g, "+").replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    return Buffer.from(s, "base64").toString("utf8");
  } catch (e) {
    return null;
  }
}

// Construit l'URL proxifiée "path-based" à partir d'une URL distante (instance URL).
function toPathBased(u) {
  const cpo = encodeCpo(u.origin);
  let search = (u.search || "").replace(/^\?/, "");
  search = search
    .split("&")
    .filter((p) => p && p.indexOf(CPO + "=") !== 0 && p.indexOf(CPA + "=") !== 0)
    .join("&");
  return u.pathname + (search ? "?" + search + "&" : "?") + CPO + "=" + cpo + (u.hash || "");
}

// ---------------------------------------------------------------------------
// Middleware Express : traduit les requêtes path-based en requêtes unblocker,
// et récupère les requêtes "cassées" (URL relatives sans __cpo) via le referer.
// ---------------------------------------------------------------------------
function proxyByPath(req, res, next) {
  const raw = req.originalUrl || req.url;

  if (raw.indexOf("/proxy/") === 0) return next(); // schéma classique → unblocker

  let u;
  try {
    u = new URL(raw, "http://localhost");
  } catch (e) {
    return next();
  }

  if (isReservedPath(u.pathname)) return next(); // Scramjet / assets / santé

  const cpo = u.searchParams.get(CPO) || u.searchParams.get(CPA);

  if (cpo) {
    const decoded = decodeCpo(cpo);
    if (!decoded || !/^https?:\/\//i.test(decoded)) return next();
    u.searchParams.delete(CPO);
    u.searchParams.delete(CPA);
    const curQ = u.searchParams.toString();
    let remote;
    try {
      const d = new URL(decoded);
      if (d.pathname !== "/" || d.search) {
        // __cpa : valeur = URL complète du site
        remote = decoded + (curQ ? (decoded.indexOf("?") === -1 ? "?" : "&") + curQ : "");
      } else {
        remote = d.origin + u.pathname + (curQ ? "?" + curQ : "");
      }
    } catch (e) {
      return next();
    }
    // On réécrit l'URL interne : unblocker retrouve son schéma /proxy/<url>.
    req.url = "/proxy/" + remote;
    return next();
  }

  // Pas de __cpo ni de préfixe : si la page d'origine était en mode path-based,
  // on rejoue la requête sur le bon site (redirection 307 → garde le bon chemin
  // dans la barre d'adresse pour les navigations).
  const ref = req.headers.referer;
  if (!ref) return next();
  let ru;
  try {
    ru = new URL(ref);
  } catch (e) {
    return next();
  }
  let ourHost;
  try {
    ourHost = new URL("http://" + (req.headers.host || "")).hostname;
  } catch (e) {
    return next();
  }
  if (ru.hostname !== ourHost) return next(); // referer externe → hors sujet
  if (ru.pathname.indexOf("/proxy/") === 0) return next(); // géré par unblocker
  if (isReservedPath(ru.pathname)) return next(); // page Scramjet → son SW décide
  const refCpo = ru.searchParams.get(CPO);
  if (!refCpo) return next(); // page UI (pas de __cpo)
  const origin = decodeCpo(refCpo);
  if (!origin || !/^https?:\/\//i.test(origin)) return next();

  let u2;
  try {
    u2 = new URL(raw, "http://localhost");
  } catch (e) {
    return next();
  }
  u2.searchParams.delete(CPO);
  u2.searchParams.delete(CPA);
  const curQ = u2.searchParams.toString();
  const remote = origin.replace(/\/+$/, "") + u2.pathname + (curQ ? "?" + curQ : "");
  try {
    res.redirect(307, toPathBased(new URL(remote)));
  } catch (e) {
    next();
  }
}

// ---------------------------------------------------------------------------
// Middlewares unblocker (requêtes)
// ---------------------------------------------------------------------------

// Retire les en-têtes qui exposent l'identité/réseau du client auprès du site distant :
// le site voit uniquement l'IP du serveur proxy (ex: celle de Render).
function stripClientIdentity(data) {
  const headers = data.headers || {};
  const identityHeaders = [
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-real-ip",
    "true-client-ip",
    "cf-connecting-ip",
    "client-ip",
  ];
  for (const name of identityHeaders) delete headers[name];
}

// Le navigateur envoie "Origin: https://<notre-proxy>" puisque la page vit sur
// notre origine : le site distant attend sa propre origine et renvoie 403.
// On remplace l'origine du proxy par l'origine réelle du site cible.
function rewriteOrigin(data) {
  const headers = data.headers || {};
  const origin = headers.origin;
  if (!origin || !data.url) return;
  let remote;
  try {
    const u = new URL(data.url);
    remote = u.protocol + "//" + u.host;
  } catch (e) {
    return;
  }
  const host = data.clientRequest && data.clientRequest.headers.host;
  if (host && (origin === "http://" + host || origin === "https://" + host)) {
    headers.origin = remote;
  }
}

// En mode path-based, le referer envoyé par le navigateur est notre propre URL
// (ex: https://proxy/explore?__cpo=...). On le traduit en referer distant réel,
// ou on le supprime s'il n'est pas traduisible (page UI).
function rewritePathReferer(data) {
  const ref = data.headers.referer;
  if (!ref) return;
  let u;
  try {
    u = new URL(ref);
  } catch (e) {
    return;
  }
  let ourHost;
  try {
    ourHost = new URL("http://" + (data.clientRequest.headers.host || "")).hostname;
  } catch (e) {
    return;
  }
  if (u.hostname !== ourHost) return; // déjà traduit ou externe
  if (u.pathname.indexOf("/proxy/") === 0) return; // déjà géré par unblocker
  const cpo = u.searchParams.get(CPO);
  const origin = cpo ? decodeCpo(cpo) : null;
  if (!origin || !/^https?:\/\//i.test(origin)) {
    delete data.headers.referer;
    return;
  }
  u.searchParams.delete(CPO);
  u.searchParams.delete(CPA);
  data.headers.referer = origin.replace(/\/+$/, "") + u.pathname + u.search;
}

// ---------------------------------------------------------------------------
// Cookies côté serveur : en mode path-based les cookies du navigateur ont un
// path "/proxy/..." qui ne matche plus, donc on tient le stockage de cookies
// côté serveur (par site distant) et on les rattache aux requêtes sortantes.
//
// Le stockage est cloisonné par visiteur : chaque navigateur reçoit un cookie
// de session aléatoire (__apx_sid, HttpOnly) et ne voit que ses propres
// cookies distants. Sessions inactives purgées après SESSION_IDLE_MS.
// ---------------------------------------------------------------------------
const SID_COOKIE = "__apx_sid";
const SID_RE = /^[a-f0-9]{32}$/;
const SESSION_IDLE_MS = 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;
const MAX_HOSTS_PER_SESSION = 200;
const MAX_COOKIES_PER_HOST = 80;

// Cookies posés sur le domaine d'aproxy lui-même (session, AdSense, message de
// consentement) : le navigateur les envoie aussi sur les chemins proxifiés,
// ils ne doivent jamais partir vers un site distant.
const OWN_COOKIE_RE = /^(__apx_sid|__gads|__gpi|__eoi|FCCDCF|FCNEC|_gcl_[A-Za-z0-9_]+)$/;

// sid -> { seen, sites: Map(host distant -> Map(nom -> {value, path, expires})) }
// L'ordre d'insertion de la Map sert d'ordre LRU : la première entrée est la
// moins récemment utilisée.
const sessions = new Map();

function sessionSites(sid, create) {
  let s = sessions.get(sid);
  if (s) {
    sessions.delete(sid);
  } else {
    if (!create) return null;
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    s = { seen: 0, sites: new Map() };
  }
  s.seen = Date.now();
  sessions.set(sid, s);
  return s.sites;
}

setInterval(() => {
  const limit = Date.now() - SESSION_IDLE_MS;
  for (const [sid, s] of sessions) {
    if (s.seen >= limit) break;
    sessions.delete(sid);
  }
}, 10 * 60 * 1000).unref();

// Requête : lit (ou crée) l'identifiant de session du visiteur et retire de
// l'en-tête Cookie sortant tous les cookies propres à aproxy.
function resolveSession(data) {
  let sid = null;
  const kept = [];
  const raw = data.headers.cookie;
  if (raw) {
    for (const part of String(raw).split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      if (name === SID_COOKIE) {
        if (SID_RE.test(value)) sid = value;
        continue;
      }
      if (OWN_COOKIE_RE.test(name)) continue;
      kept.push(name + "=" + value);
    }
  }
  if (kept.length) data.headers.cookie = kept.join("; ");
  else delete data.headers.cookie;
  if (!sid) {
    sid = crypto.randomBytes(16).toString("hex");
    data.apxNewSid = true;
  }
  data.apxSid = sid;
}

// Réponse : pose le cookie de session si le visiteur n'en avait pas encore.
function issueSessionCookie(data) {
  if (!data.apxNewSid || !data.apxSid) return;
  const secure = data.clientRequest && data.clientRequest.secure ? "; Secure" : "";
  const line = `${SID_COOKIE}=${data.apxSid}; Path=/; HttpOnly; SameSite=Lax${secure}`;
  const existing = data.headers["set-cookie"];
  if (!existing) data.headers["set-cookie"] = [line];
  else if (Array.isArray(existing)) existing.push(line);
  else data.headers["set-cookie"] = [existing, line];
}

function captureCookies(data) {
  const setCookies = data.headers && data.headers["set-cookie"];
  if (!setCookies || !setCookies.length || !data.apxSid) return;
  let sites = null;
  for (const line of setCookies) {
    const parts = String(line).split(";");
    const nv = parts[0] || "";
    const eq = nv.indexOf("=");
    if (eq <= 0) continue;
    const name = nv.slice(0, eq).trim();
    const value = nv.slice(eq + 1);
    let cpath = "/";
    let expires = 0;
    for (let i = 1; i < parts.length; i++) {
      const a = parts[i];
      const ai = a.indexOf("=");
      const k = (ai === -1 ? a : a.slice(0, ai)).trim().toLowerCase();
      const v = ai === -1 ? "" : a.slice(ai + 1).trim();
      if (k === "path") cpath = v;
      else if (k === "expires") {
        const t = Date.parse(v);
        if (!isNaN(t)) expires = t;
      } else if (k === "max-age") {
        const t = Date.now() + Number(v) * 1000;
        if (!isNaN(t) && isFinite(t)) expires = t;
      }
    }
    // unblocker a réécrit le path en /proxy/<proto>://<host>/<chemin d'origine>
    const m = cpath.match(/^\/proxy\/(https?:\/\/[^/]+)(\/.*)?$/);
    if (!m) continue; // cookie hors proxy → ignorer
    let rhost;
    try {
      rhost = new URL(m[1]).host;
    } catch (e) {
      continue;
    }
    if (!sites) sites = sessionSites(data.apxSid, true);
    if (!sites.has(rhost)) {
      if (sites.size >= MAX_HOSTS_PER_SESSION) continue;
      sites.set(rhost, new Map());
    }
    const site = sites.get(rhost);
    if (site.size >= MAX_COOKIES_PER_HOST && !site.has(name)) continue;
    if (expires && expires < Date.now()) site.delete(name);
    else site.set(name, { value: value, path: m[2] || "/", expires: expires });
  }
}

function cookiePathMatches(cpath, reqPath) {
  if (!cpath || cpath === "/") return true;
  if (reqPath === cpath) return true;
  if (cpath.charAt(cpath.length - 1) === "/") return reqPath.indexOf(cpath) === 0;
  return reqPath.indexOf(cpath + "/") === 0;
}

function applyJarCookies(data) {
  let u;
  try {
    u = new URL(data.url);
  } catch (e) {
    return;
  }
  if (!data.apxSid) return;
  const sites = sessionSites(data.apxSid, false);
  const site = sites && sites.get(u.host);
  if (!site || !site.size) return;
  const jar = {};
  const raw = data.headers.cookie;
  if (raw) {
    for (const part of String(raw).split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      jar[part.slice(0, eq).trim()] = part.slice(eq + 1);
    }
  }
  const now = Date.now();
  let changed = false;
  for (const [name, c] of site) {
    if (c.expires && c.expires < now) {
      site.delete(name);
      continue;
    }
    if (!cookiePathMatches(c.path, u.pathname)) continue;
    jar[name] = c.value;
    changed = true;
  }
  if (changed) {
    data.headers.cookie = Object.keys(jar)
      .map((k) => k + "=" + jar[k])
      .join("; ");
  }
}

// ---------------------------------------------------------------------------
// Middlewares unblocker (réponses)
// ---------------------------------------------------------------------------

// Retire des réponses proxifiées les en-têtes qui bloquent l'affichage dans une <iframe>.
// (unblocker supprime déjà le CSP standard ; on couvre aussi X-Frame-Options et les variantes.)
function stripFramingHeaders(data) {
  const headers = data.headers || {};
  delete headers["x-frame-options"];
  delete headers["content-security-policy"];
  delete headers["content-security-policy-report-only"];
  // Les pages tierces servies sous notre domaine ne doivent pas être indexées.
  headers["x-robots-tag"] = "noindex, nofollow";
}

// Redirections distantes → URL path-based (sinon la navigation bascule en mode
// /proxy/... et les SPA revoient un mauvais location.pathname).
function rewriteLocationHeader(data) {
  const loc = data.headers && data.headers.location;
  if (!loc) return;
  const m = loc.match(/^(?:https?:\/\/[^/]+)?\/proxy\/(https?:\/\/[^"'<>\s]+)$/i);
  if (m) {
    try {
      data.headers.location = toPathBased(new URL(m[1]));
      return;
    } catch (e) {}
  }
  let base = null;
  try {
    base = new URL(data.url);
  } catch (e) {
    return;
  }
  if (loc.charAt(0) === "/" && loc.substr(0, 2) !== "//") {
    try {
      data.headers.location = toPathBased(new URL(loc, base));
    } catch (e) {}
  }
}

// Réécrit dans le HTML toutes les URLs /proxy/<url distante> vers le format
// path-based /chemin?__cpo=... (links, scripts, srcset, JS inline, CSS inline).
// Le schéma path-based est celui qui garde le vrai chemin du site dans l'URL.
function convertHtmlChunk(s, base) {
  // srcset : URLs séparées par des virgules (la 2e URL d'un srcset n'est pas
  // réécrite par unblocker → fuite directe vers le site distant, on la reprend)
  s = s.replace(/(srcset\s*=\s*)(["'])([^"']*)\2/gi, (m, pre, q, val) => {
    const items = val.split(",").map((item) => {
      const t = item.trim();
      if (!t) return item;
      const sp = t.search(/\s/);
      const u = sp === -1 ? t : t.slice(0, sp);
      const rest = sp === -1 ? "" : t.slice(sp);
      return convertSimpleUrl(u, base) + rest;
    });
    return pre + q + items.join(",") + q;
  });
  // URLs préfixées par unblocker
  s = s.replace(/\/proxy\/(https?:\/\/[^"'()\s<>\\]+)/g, (m, abs) => {
    try {
      return toPathBased(new URL(abs));
    } catch (e) {
      return m;
    }
  });
  return s;
}

function convertSimpleUrl(u, base) {
  if (!u) return u;
  if (/^(data|blob|javascript|mailto|about):/i.test(u)) return u;
  try {
    if (u.indexOf("/proxy/") === 0) return toPathBased(new URL(u.slice(7)));
    if (/^https?:\/\//i.test(u)) return toPathBased(new URL(u));
    return toPathBased(new URL(u, base));
  } catch (e) {
    return u;
  }
}

function htmlToPathBased(data) {
  if (HTML_TYPES.indexOf(data.contentType) === -1) return;
  let base = null;
  try {
    base = new URL(data.url);
  } catch (e) {
    return;
  }
  let pending = "";
  data.stream = data.stream.pipe(
    new Transform({
      decodeStrings: false,
      transform: function (chunk, encoding, next) {
        let s = pending + chunk.toString();
        pending = "";
        // On retient la fin du chunk tant qu'une URL potentiellement coupée
        // par la coupure des paquets n'est pas terminée.
        const idx = s.lastIndexOf("/proxy/");
        if (idx !== -1 && !/["'\s<>)]/.test(s.slice(idx))) {
          pending = s.slice(idx);
          s = s.slice(0, idx);
        } else {
          const m = s.match(/\/(?:p|pr|pro|prox|proxy|proxy\/)$/);
          if (m) {
            pending = s.slice(s.length - m[0].length);
            s = s.slice(0, s.length - m[0].length);
          }
        }
        this.push(convertHtmlChunk(s, base), "utf8");
        next();
      },
      flush: function (done) {
        if (pending) this.push(convertHtmlChunk(pending, base), "utf8");
        done();
      },
    })
  );
}

const unblocker = new Unblocker({
  prefix: "/proxy/",
  httpAgent,
  httpsAgent,
  requestMiddleware: [stripClientIdentity, rewriteOrigin, rewritePathReferer, resolveSession, applyJarCookies],
  responseMiddleware: [
    stripFramingHeaders,
    rewriteLocationHeader,
    captureCookies,
    issueSessionCookie,
    htmlToPathBased,
  ],
});

app.use(cors());

// API des boîtes temporaires (route webhook en corps brut pour vérifier Svix).
registerMailRoutes(app);

// API du chat IA (clé NVIDIA côté serveur uniquement).
const CHAT_STATUS = registerChatRoutes(app);

// ---------------------------------------------------------------------------
// Ressources Scramjet / controller / epoxy (versions épinglées : cache 1 jour)
// ---------------------------------------------------------------------------
const BUNDLE_CACHE = "public, max-age=86400";

// Script injecté en tête de chaque page proxifiée (config.injectPath de
// public/proxy-client.js) : public/page-shim.js suivi de controller.inject.js.
// Le nom finit par "inject.js" : Scramjet le masque ainsi dans les traces
// d'erreur et les PerformanceEntry de la page (scramjetConfig.maskedfiles).
// Sans cache long : il change avec page-shim.js, sous le même nom.
const INJECT_SCRIPT = Buffer.from(
  fs.readFileSync(path.join(__dirname, "public", "page-shim.js"), "utf8") +
    "\n;\n" +
    fs
      .readFileSync(path.join(controllerPath, "controller.inject.js"), "utf8")
      .replace(/\n\/\/# sourceMappingURL=\S+\s*$/, "\n")
);
const INJECT_ETAG = `W/"${crypto.createHash("sha1").update(INJECT_SCRIPT).digest("hex").slice(0, 16)}"`;
const INJECT_COMPRESSED = {
  br: zlib.brotliCompressSync(INJECT_SCRIPT, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } }),
  gzip: zlib.gzipSync(INJECT_SCRIPT, { level: 9 }),
};

app.get("/controller/aproxy.inject.js", (req, res) => {
  const enc = pickEncoding(req);
  const etag = enc ? INJECT_ETAG.replace(/"$/, `-${enc}"`) : INJECT_ETAG;
  res.setHeader("Content-Type", MIME[".js"]);
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("ETag", etag);
  res.setHeader("Vary", "Accept-Encoding");
  if (req.headers["if-none-match"] === etag) {
    res.statusCode = 304;
    return res.end();
  }
  const body = enc ? INJECT_COMPRESSED[enc] : INJECT_SCRIPT;
  if (enc) res.setHeader("Content-Encoding", enc);
  res.setHeader("Content-Length", body.length);
  res.end(req.method === "HEAD" ? undefined : body);
});

app.use("/scramjet", serveStatic(scramjetPath, () => BUNDLE_CACHE));
app.use("/controller", serveStatic(controllerPath, () => BUNDLE_CACHE));
app.use("/epoxy", serveStatic(epoxyPath, () => BUNDLE_CACHE));

// Moteur de l'extension Chess Advisor (public/chess-extension.js). Le réseau pèse
// 40 Mo : il vient du paquet npm, pas du dépôt, et passe sans compression (gain
// de 16 % seulement). Version épinglée, donc cache d'un an.
const stockfishPath = path.join(path.dirname(require.resolve("stockfish/package.json")), "src");
for (const [name, type] of [
  ["stockfish-nnue-16-single.wasm", "application/wasm"],
  ["nn-5af11540bbfe.nnue", "application/octet-stream"],
]) {
  app.get(`/extensions/chess/engine/${name}`, (req, res) => {
    res.setHeader("Content-Type", type);
    res.sendFile(path.join(stockfishPath, name), { maxAge: "365d", immutable: true });
  });
}

// Le Service Worker est servi à la racine : son scope est "/", qui couvre le
// préfixe des frames (/~/sj/...). Pas d'en-tête Service-Worker-Allowed requis.
// Jamais mis en cache : un worker périmé casse toute navigation.
app.get("/sw.js", (req, res) => {
  res.setHeader("Content-Type", "text/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(__dirname, "public", "sw.js"));
});

// Script client patché d'unblocker (bugs corrigés : fixUrl sur non-strings,
// Request.url en lecture seule) — doit être servi AVANT le middleware unblocker,
// qui répond sinon avec le fichier non patché du paquet.
app.get("/proxy/client/unblocker-client.js", (req, res) => {
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=300");
  res.sendFile(path.join(__dirname, "public", "unblocker-client.js"));
});

// Route de santé pour Render / monitors
// /favicon.ico : demandé d'office par les navigateurs et les robots, même sans
// <link rel="icon">. On sert le PNG 32x32 (accepté sous ce nom partout).
app.get("/favicon.ico", (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.type("image/png").sendFile(path.join(__dirname, "public", "_site", "favicon-32x32.png"));
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

// /~/sj/... n'atteint le serveur que si le Service Worker ne contrôle pas la
// page. Ne redirige pas vers / : dans l'iframe Scramjet, cela réafficherait
// l'accueil avec une seconde barre de navigation.
app.get(/^\/~\/sj\//, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(503).type("text/plain").send(
    "Le proxy n'a pas démarré correctement. Recharge la page et réessaie."
  );
});

// Schéma path-based (__cpo) + récupération des requêtes sans __cpo
app.use(proxyByPath);

// unblocker intercepte /proxy/<url>
app.use(unblocker);

// Pages du site (interface + contenu). Placées après proxyByPath/unblocker :
// "/?__cpo=..." reste une page proxifiée.
app.get(Object.keys(PAGES), sendView);

// Robots : le proxy sert des pages tierces, qui ne doivent jamais être
// associées au contenu d'aproxy dans les résultats de recherche. /mail reste
// explorable afin que Google puisse lire sa balise noindex.
app.get("/robots.txt", (req, res) => {
  const lines = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /proxy/",
    "Disallow: /~/sj/",
    "Disallow: /wisp",
    "Disallow: /api/",
    "Disallow: /_site/slot/",
    "Disallow: /*?__cpo=",
    "Disallow: /*&__cpo=",
    "Disallow: /*?__cpa=",
    "Disallow: /*&__cpa=",
    "",
    `Sitemap: ${CANONICAL_ORIGIN}/sitemap.xml`,
  ];
  res.type("text/plain").send(lines.join("\n") + "\n");
});

app.get("/sitemap.xml", (req, res) => {
  const urls = SITEMAP_PATHS
    .map((p) => `  <url><loc>${CANONICAL_ORIGIN}${p}</loc></url>`)
    .join("\n");
  res
    .type("application/xml")
    .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
});

// ads.txt exigé par AdSense pour autoriser Google à vendre l'inventaire.
app.get("/ads.txt", (req, res) => {
  if (!ADSENSE_CLIENT) return res.status(404).type("text/plain").send("Not found");
  res.type("text/plain").send(`google.com, ${ADSENSE_CLIENT.slice(3)}, DIRECT, f08c47fec0942fa0\n`);
});

// Annonces Adsterra : une page par taille, plus « native », en iframe (ads.js).
app.get("/_site/slot/:size", (req, res, next) => {
  if (!ADS_ENABLED) return next();
  const { size } = req.params;
  let page;
  if (size === "native") page = adsterraNativePage();
  else if (Object.prototype.hasOwnProperty.call(ADSTERRA.banners, size)) {
    page = adsterraSlotPage(ADSTERRA.banners[size]);
  } else return next();
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("X-Robots-Tag", "noindex");
  res.setHeader("Content-Security-Policy", AD_SANDBOX_CSP + (size === "native" ? "" : " allow-same-origin"));
  res.send(page);
});

// Fichiers statiques (public/*) : scripts du proxy et /_site/ (CSS, JS, logo).
// Les pages les appellent avec ?v=<empreinte> : mis en cache un an, et l'URL
// change d'elle-même au prochain déploiement qui modifie un fichier.
app.use(
  serveStatic(path.join(__dirname, "public"), (req) =>
    req.query.v ? "public, max-age=31536000, immutable" : "public, max-age=300"
  )
);

const server = app.listen(PORT, HOST, () => {
  console.log(`Proxy server listening on http://localhost:${PORT}`);
  console.log(`  Scramjet     : /~/sj/<id>/<id>/<url>  (Service Worker + Wisp)`);
  console.log(`  Wisp         : ws(s)://<host>/wisp/`);
  console.log(`  unblocker    : /proxy/<url> et /<chemin>?__cpo=<origin>`);
  console.log(
    `  AdSense      : ${ADSENSE_CLIENT ? ADSENSE_CLIENT + (ADSENSE_SLOT ? " / bloc " + ADSENSE_SLOT : " (annonces auto)") : "désactivé"}`
  );
  console.log(`  Adsterra     : ${ADS_ENABLED ? "actif" : "désactivé (ADS=off)"}`);
  console.log(
    `  Lien direct  : ${ADS_ENABLED && ADSTERRA.directLink ? "clic sur « Créer une adresse » (/mail)" : "aucun (ADS_DIRECT_LINK vide)"}`
  );
  console.log(
    `  Pages légales: ${SITE_OWNER} / ${SITE_CONTACT} / source ${SITE_SOURCE_URL || "sur demande"}`
  );
  console.log(`  Chat IA      : ${CHAT_STATUS}`);
  console.log(`  Anti-veille  : ${startKeepAlive()}`);
});

// /wisp/ = relais TCP brut ouvert à qui connaît l'URL du service ; si le lien
// circule, le trafic sortant est facturé et imputé à votre compte Render.
server.on("upgrade", (req, socket, head) => {
  let pathname = "/";
  try {
    pathname = new URL(req.url, "http://localhost").pathname;
  } catch (e) {}
  if (pathname === "/wisp" || pathname.indexOf("/wisp/") === 0) {
    wisp.routeRequest(req, socket, head);
    return;
  }
  unblocker.onUpgrade(req, socket, head);
});
