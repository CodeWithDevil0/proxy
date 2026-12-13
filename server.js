const fs = require("fs");
const path = require("path");
const express = require("express");
const cors = require("cors");
const { Transform } = require("stream");
const Unblocker = require("unblocker");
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
const RESERVED_PREFIXES = ["/~/sj/", "/scramjet/", "/controller/", "/epoxy/", "/wisp"];
const RESERVED_EXACT = ["/sw.js", "/proxy-client.js", "/health", "/favicon.ico", "/ads.txt"];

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

const INDEX_HTML = path.join(__dirname, "public", "index.html");

function sendIndex(req, res, next) {
  fs.readFile(INDEX_HTML, "utf8", (err, html) => {
    if (err) return next(err);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.send(html.replace("<!--ADSENSE_HEAD-->", adsenseHead()).replace("<!--ADSENSE_SLOT-->", adsenseSlot()));
  });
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
// ---------------------------------------------------------------------------
const cookieJar = new Map(); // host distant -> Map(nom -> {value, path, expires})

function captureCookies(data) {
  const setCookies = data.headers && data.headers["set-cookie"];
  if (!setCookies || !setCookies.length) return;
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
    if (!cookieJar.has(rhost)) cookieJar.set(rhost, new Map());
    const site = cookieJar.get(rhost);
    if (site.size > 80 && !site.has(name)) continue;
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
  const site = cookieJar.get(u.host);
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
  requestMiddleware: [stripClientIdentity, rewriteOrigin, rewritePathReferer, applyJarCookies],
  responseMiddleware: [stripFramingHeaders, rewriteLocationHeader, captureCookies, htmlToPathBased],
});

app.use(cors());

// ---------------------------------------------------------------------------
// Ressources Scramjet / controller / epoxy
// ---------------------------------------------------------------------------

function staticHeaders(res, filePath) {
  if (/\.mjs$/.test(filePath)) {
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
  } else if (/\.wasm$/.test(filePath)) {
    res.setHeader("Content-Type", "application/wasm");
  }
}

app.use("/scramjet", express.static(scramjetPath, { setHeaders: staticHeaders }));
app.use("/controller", express.static(controllerPath, { setHeaders: staticHeaders }));
app.use("/epoxy", express.static(epoxyPath, { setHeaders: staticHeaders }));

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
app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

// /~/sj/... n'atteint le serveur que si le Service Worker ne contrôle pas la
// page : l'identifiant de frame est généré à l'exécution et n'existe que dans
// le worker. Rien à servir ici, on renvoie l'utilisateur à l'interface.
app.get(/^\/~\/sj\//, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.redirect(302, "/");
});

// Schéma path-based (__cpo) + récupération des requêtes sans __cpo
app.use(proxyByPath);

// unblocker intercepte /proxy/<url>
app.use(unblocker);

// Interface, avec les balises AdSense insérées si elles sont configurées.
// Placée après proxyByPath/unblocker : "/?__cpo=..." reste une page proxifiée.
app.get(["/", "/index.html"], sendIndex);

// ads.txt exigé par AdSense pour autoriser Google à vendre l'inventaire.
app.get("/ads.txt", (req, res) => {
  if (!ADSENSE_CLIENT) return res.status(404).type("text/plain").send("Not found");
  res.type("text/plain").send(`google.com, ${ADSENSE_CLIENT.slice(3)}, DIRECT, f08c47fec0942fa0\n`);
});

// Frontend statique (public/*) ; index.html est servi par sendIndex ci-dessus
app.use(express.static(path.join(__dirname, "public"), { setHeaders: staticHeaders }));

const server = app.listen(PORT, () => {
  console.log(`Proxy server listening on http://localhost:${PORT}`);
  console.log(`  Scramjet     : /~/sj/<id>/<id>/<url>  (Service Worker + Wisp)`);
  console.log(`  Wisp         : ws(s)://<host>/wisp/`);
  console.log(`  unblocker    : /proxy/<url> et /<chemin>?__cpo=<origin>`);
  console.log(
    `  AdSense      : ${ADSENSE_CLIENT ? ADSENSE_CLIENT + (ADSENSE_SLOT ? " / bloc " + ADSENSE_SLOT : " (annonces auto)") : "désactivé"}`
  );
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
