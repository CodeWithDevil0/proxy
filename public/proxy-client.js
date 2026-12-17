// Cablage de l'interface sur Scramjet.
//
// Pourquoi Scramjet et pas une reecriture d'URL cote serveur : les sites qui
// fabriquent leurs URL a l'execution (segments DASH/HLS pousses dans
// MediaSource, GraphQL, WebSocket) ne sont jamais vus par une regex appliquee
// au HTML. L'interception se fait donc dans le navigateur, au niveau requete :
//
//   page -> Service Worker (Scramjet) -> transport epoxy (pile TLS en WASM)
//        -> WebSocket Wisp -> relais TCP du serveur -> site distant
//
// scramjet.js et controller.api.js sont charges en amont par index.html comme
// scripts classiques : les globales $scramjet et $scramjetController existent
// deja ici. Seul le transport est un module ES, d'ou l'import ci-dessous.

import EpoxyClient from "/epoxy/index.mjs";

const PREFIX = "/~/sj/";
const SW_PATH = "/sw.js";

export const WISP_URL =
  (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/wisp/";

const form = document.getElementById("urlForm");
const input = document.getElementById("urlInput") || document.getElementById("heroInput");
const loader = document.getElementById("loader");
const loaderLabel = document.getElementById("loaderLabel");
const welcome = document.getElementById("welcome");
const errorBar = document.getElementById("errorBar");
const heroForm = document.getElementById("heroForm");
const heroInput = document.getElementById("heroInput");
const proxyTabs = document.getElementById("proxyTabs");
const proxyTabsList = document.getElementById("proxyTabsList");
const newTabBtn = document.getElementById("newTabBtn");
const proxyViewport = document.getElementById("proxyViewport");
const proxyFrameStack = document.getElementById("proxyFrameStack");
const proxyLoading = document.getElementById("proxyLoading");
const proxyLoadingTitle = document.getElementById("proxyLoadingTitle");
const proxyLoadingTarget = document.getElementById("proxyLoadingTarget");
const proxyLoadingProgress = document.getElementById("proxyLoadingProgress");
const proxyStepTunnel = document.getElementById("proxyStepTunnel");
const proxyStepSite = document.getElementById("proxyStepSite");
const proxyLoadingTip = document.getElementById("proxyLoadingTip");

let readyPromise = null;
let tabs = [];
let activeTabId = null;
let nextTabId = 1;
let chessModule = null; // chess-extension.js, charge a la premiere visite de chess.com

function setLoading(active, label) {
  loader.classList.toggle("active", active);
  loaderLabel.textContent = label || "Chargement…";
}

function showError(message) {
  errorBar.textContent = message;
  errorBar.classList.add("visible");
}

function clearError() {
  errorBar.textContent = "";
  errorBar.classList.remove("visible");
}

function renderTabs() {
  proxyTabsList.replaceChildren();
  proxyTabs.hidden = tabs.length === 0;
  document.body.classList.toggle("has-proxy-tabs", tabs.length > 0);

  tabs.forEach(function (tab) {
    const item = document.createElement("div");
    item.className = "proxy-tab" + (tab.id === activeTabId ? " is-active" : "");

    const select = document.createElement("button");
    select.className = "proxy-tab-select";
    select.type = "button";
    select.setAttribute("role", "tab");
    select.setAttribute("aria-selected", tab.id === activeTabId ? "true" : "false");
    select.title = tab.label;
    select.addEventListener("click", function () { activateTab(tab); });

    const favicon = document.createElement("span");
    favicon.className = "proxy-tab-favicon";
    favicon.setAttribute("aria-hidden", "true");
    favicon.textContent = tab.label.charAt(0).toUpperCase() || "A";

    const label = document.createElement("span");
    label.className = "proxy-tab-label";
    label.textContent = tab.label;
    select.append(favicon, label);

    const close = document.createElement("button");
    close.className = "proxy-tab-close";
    close.type = "button";
    close.setAttribute("aria-label", "Fermer " + tab.label);
    close.title = "Fermer l’onglet";
    close.textContent = "×";
    close.addEventListener("click", function (event) { closeTab(tab, event); });

    item.append(select, close);
    proxyTabsList.append(item);
  });
}

function createTab() {
  if (tabs.length >= 12) {
    showError("Tu as atteint la limite de 12 onglets. Ferme-en un pour continuer.");
    return null;
  }
  const tab = {
    id: nextTabId++,
    label: "Nouvel onglet",
    url: "",
    iframe: null,
    frame: null,
    loading: false,
    phase: "tunnel",
    hasNavigated: false,
  };
  tabs.push(tab);
  return tab;
}

function createTabFrame(tab) {
  const frameElement = document.createElement("iframe");
  frameElement.className = "proxy-frame";
  frameElement.title = "Page ouverte via aproxy";
  frameElement.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; fullscreen; gyroscope; picture-in-picture; web-share");
  frameElement.setAttribute("allowfullscreen", "");
  frameElement.addEventListener("load", function () {
    if (!tab.hasNavigated || frameElement.src === "about:blank") return;
    tab.loading = false;
    if (tab.id === activeTabId) {
      setLoading(false);
      updateProxyLoading(tab);
    }
  });
  proxyFrameStack.append(frameElement);
  tab.iframe = frameElement;
  return frameElement;
}

function updateProxyLoading(tab) {
  if (!tab || tab.id !== activeTabId) return;
  proxyLoading.hidden = !tab.loading;
  if (!tab.loading) return;

  const waitingForSite = tab.phase === "site";
  proxyLoadingTitle.textContent = waitingForSite ? "Le site arrive" : "Préparation du tunnel";
  proxyLoadingTarget.textContent = tab.label;
  proxyLoadingProgress.style.width = waitingForSite ? "68%" : "30%";
  proxyStepTunnel.classList.toggle("is-active", !waitingForSite);
  proxyStepTunnel.classList.toggle("is-done", waitingForSite);
  proxyStepSite.classList.toggle("is-active", waitingForSite);
  proxyLoadingTip.textContent = waitingForSite
    ? "Certains sites répondent lentement à travers un proxy. Si la page reste bloquée, réessaie ou ouvre-la dans un nouvel onglet."
    : "Aproxy prépare la connexion avant d’ouvrir le site. Le premier démarrage peut prendre quelques secondes.";
}

function activateTab(tab) {
  if (!tab) {
    activeTabId = null;
    renderTabs();
    proxyViewport.hidden = true;
    welcome.classList.remove("hidden");
    setLoading(false);
    return;
  }
  activeTabId = tab.id;
  renderTabs();
  tabs.forEach(function (item) {
    if (item.iframe) item.iframe.classList.toggle("is-active", item.id === activeTabId);
  });
  const hasPage = Boolean(tab.url);
  welcome.classList.toggle("hidden", hasPage);
  proxyViewport.hidden = !hasPage;
  if (hasPage && tab.loading) {
    setLoading(true, tab.phase === "site" ? "Chargement du site…" : "Connexion au tunnel…");
    updateProxyLoading(tab);
  } else {
    setLoading(false);
    proxyLoading.hidden = true;
  }
}

function closeTab(tab, event) {
  event.stopPropagation();
  const index = tabs.indexOf(tab);
  if (index < 0) return;
  const wasActive = tab.id === activeTabId;
  if (chessModule && tab.iframe) chessModule.stop(tab.iframe);
  if (tab.iframe) tab.iframe.remove();
  tabs.splice(index, 1);
  if (wasActive) activateTab(tabs[Math.max(0, index - 1)] || null);
  else renderTabs();
}

function labelForUrl(raw, target) {
  const value = (raw || "").trim();
  if (/\s/.test(value)) return value.length > 24 ? value.slice(0, 23) + "…" : value;
  try {
    const url = new URL(target);
    if (url.hostname.endsWith("duckduckgo.com")) {
      const query = url.searchParams.get("q");
      if (query) return query.length > 24 ? query.slice(0, 23) + "…" : query;
    }
    return url.hostname.replace(/^www\./, "");
  } catch (e) {
    return "Page proxy";
  }
}

// DuckDuckGo plutot que Google : Google repond par un captcha aux IP de
// datacenter (Render).
const SEARCH_URL = "https://duckduckgo.com/?q=";

// Un nom d'hote "ouvrable" : localhost, IPv4, IPv6 entre crochets, ou des
// etiquettes separees par des points dont la derniere ressemble a une
// extension de domaine (lettres, ou punycode xn--).
function looksLikeHost(hostname) {
  if (hostname === "localhost") return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true;
  if (/^\[[0-9a-f:.]+\]$/i.test(hostname)) return true;
  const labels = hostname.split(".");
  if (labels.length < 2 || labels.some((l) => !l)) return false;
  const tld = labels[labels.length - 1];
  return /^[a-z]{2,63}$/i.test(tld) || /^xn--[a-z0-9-]{1,59}$/i.test(tld);
}

// Adresse -> URL a ouvrir. Tout ce qui n'est pas une adresse (pas
// d'extension de domaine, espaces...) devient une recherche DuckDuckGo.
function normalizeUrl(raw) {
  const value = (raw || "").trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;

  // L'hote est teste tel que tape : new URL() normaliserait "123" en
  // "0.0.0.123" et en ferait une adresse.
  if (!/\s/.test(value)) {
    const authority = value.split(/[/?#]/)[0].replace(/^[^@]*@/, "");
    const host = authority.startsWith("[")
      ? authority.slice(0, authority.indexOf("]") + 1)
      : authority.replace(/:\d*$/, "");
    if (looksLikeHost(host.toLowerCase())) {
      try {
        return new URL("https://" + value).href;
      } catch (e) {
        // pas une adresse valide : recherche
      }
    }
  }
  return SEARCH_URL + encodeURIComponent(value);
}

// Le Controller doit recevoir le worker qui controle vraiment cette page.
// registration.active peut exister avant que clients.claim() ait pris effet :
// lancer Scramjet trop tot envoie alors sa premiere URL directement au serveur.
async function getServiceWorker() {
  const registration = await navigator.serviceWorker.register(SW_PATH);
  await navigator.serviceWorker.ready;
  let worker = navigator.serviceWorker.controller;
  if (!worker && registration.active) {
    worker = await new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        navigator.serviceWorker.removeEventListener("controllerchange", onChange);
        reject(new Error("Le Service Worker n'a pas pris le contrôle de la page."));
      }, 15000);
      function onChange() {
        worker = navigator.serviceWorker.controller;
        if (!worker) return;
        window.clearTimeout(timeout);
        navigator.serviceWorker.removeEventListener("controllerchange", onChange);
        resolve(worker);
      }
      navigator.serviceWorker.addEventListener("controllerchange", onChange);
      onChange();
    });
  }
  if (!worker) throw new Error("Service Worker enregistre mais aucun worker actif.");
  return worker;
}

async function boot() {
  if (!window.isSecureContext) {
    throw new Error(
      "Contexte non securise : le Service Worker exige HTTPS (ou http://localhost)."
    );
  }
  if (!("serviceWorker" in navigator)) {
    throw new Error("Ce navigateur n'expose pas les Service Workers.");
  }
  if (typeof self.$scramjetController === "undefined") {
    throw new Error(
      "/scramjet/scramjet.js et /controller/controller.api.js doivent etre charges avant ce module."
    );
  }

  const Controller = self.$scramjetController.Controller;
  const controller = new Controller({
    serviceworker: await getServiceWorker(),
    transport: new EpoxyClient({ wisp: WISP_URL }),
    config: {
      prefix: PREFIX,
      scramjetPath: "/scramjet/scramjet.js",
      wasmPath: "/scramjet/scramjet.wasm",
      // controller.inject.js precede de page-shim.js (voir server.js)
      injectPath: "/controller/aproxy.inject.js",
    },
    // sourcemaps (actif par defaut) prefixe chaque script reecrit d'un appel
    // $scramjet$pushsourcemap([n,n,n,...]) : la table des reecritures en
    // tableau litteral, gardee en memoire pour toute la session. Elle ne sert
    // qu'a rendre le code d'origine dans Function.prototype.toString.
    // Desactive pour alleger les gros scripts (lecteur YouTube). Ce n'est PAS
    // la cause du crash STATUS_BREAKPOINT sur /watch : voir page-shim.js.
    scramjetConfig: {
      flags: { sourcemaps: false },
    },
  });
  await controller.wait();
  return controller;
}

// Idempotent : les navigations suivantes reutilisent le meme controller et la
// meme frame. Un echec vide le cache pour qu'un nouvel essai reparte propre.
function ensureReady() {
  if (!readyPromise) {
    readyPromise = boot().catch(function (err) {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

async function navigate(rawUrl) {
  const rawValue = rawUrl !== undefined ? rawUrl : input.value;
  const url = normalizeUrl(rawValue);
  if (!url) {
    input.focus();
    return;
  }

  let target;
  try {
    target = new URL(url).href;
  } catch (e) {
    showError("URL invalide : " + url);
    return;
  }

  clearError();
  input.value = target;
  let tab = tabs.find(function (item) { return item.id === activeTabId; });
  if (!tab || tab.url) tab = createTab();
  if (!tab) return;
  tab.url = target;
  tab.label = labelForUrl(rawValue, target);
  tab.loading = true;
  tab.phase = "tunnel";
  tab.hasNavigated = false;
  const frameElement = tab.iframe || createTabFrame(tab);
  activateTab(tab);
  updateProxyLoading(tab);
  setLoading(true, "Connexion au tunnel…");

  const ready = ensureReady();
  if (window.aproxyAds) {
    window.aproxyAds.interstitial(ready, { label: "Ouverture du site…" }).catch(function () {});
  }
  try {
    const controller = await ready;
    if (!tab.frame) tab.frame = controller.createFrame(frameElement);
  } catch (err) {
    setLoading(false);
    showError("Proxy indisponible : " + err.message);
    tab.url = "";
    tab.label = "Nouvel onglet";
    tab.loading = false;
    tab.hasNavigated = false;
    if (tab.iframe) tab.iframe.remove();
    tab.iframe = null;
    tab.frame = null;
    heroInput.value = rawValue;
    activateTab(tab);
    return;
  }

  tab.phase = "site";
  updateProxyLoading(tab);
  setLoading(true, "Chargement…");
  tab.hasNavigated = true;
  try {
    tab.frame.go(target);
  } catch (err) {
    tab.loading = false;
    updateProxyLoading(tab);
    setLoading(false);
    showError("Impossible d’ouvrir cette page : " + err.message);
  }
}

if (form) {
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    navigate();
  });
}

if (heroForm) {
  heroForm.addEventListener("submit", function (event) {
    event.preventDefault();
    if (!heroInput.value.trim()) {
      heroInput.focus();
      return;
    }
    navigate(heroInput.value);
  });
}

if (newTabBtn) {
  newTabBtn.addEventListener("click", function () {
    clearError();
    const tab = createTab();
    if (!tab) return;
    activateTab(tab);
    heroInput.value = "";
    welcome.scrollTop = 0;
    heroInput.focus();
  });
}

// Adresse reelle de la page affichee dans un onglet, ou null.
function frameUrl(iframe) {
  try {
    const path = iframe.contentWindow.location.pathname;
    const match = /^\/~\/sj\/[^/]+\/[^/]+\/(.+)$/.exec(path);
    return match ? new URL(decodeURIComponent(match[1])).href : null;
  } catch (e) {
    return null;
  }
}

// Extension Chess Advisor sur chess.com : voir chess-extension.js. L'adresse est
// relue en continu, car chess.com change de page sans recharger.
function isChessUrl(url) {
  return Boolean(url) && /^(www\.)?chess\.com$/.test(new URL(url).hostname);
}
window.setInterval(async function () {
  const open = tabs.filter(function (tab) { return tab.iframe && tab.hasNavigated; });
  if (!chessModule && !open.some(function (tab) { return isChessUrl(frameUrl(tab.iframe)); })) return;
  try {
    chessModule = await import("/chess-extension.js" + new URL(import.meta.url).search);
    await Promise.all(open.map(function (tab) {
      const iframe = tab.iframe;
      return chessModule.sync(
        iframe,
        function () { return frameUrl(iframe); },
        function (url) { tab.frame.go(url); }
      );
    }));
  } catch (err) {
    console.warn("Chess Advisor indisponible :", err);
  }
}, 500);

const chips = document.querySelectorAll(".chip");
for (let i = 0; i < chips.length; i++) {
  chips[i].addEventListener("click", function () {
    navigate(this.dataset.url);
  });
}

// Le worker, le WASM et le transport demarrent des l'ouverture de la page :
// la premiere navigation ne paie plus l'amorcage.
ensureReady().catch(function (err) {
  showError("Proxy indisponible : " + err.message);
});
