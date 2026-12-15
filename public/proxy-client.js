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

const iframe = document.getElementById("frame");
const form = document.getElementById("urlForm");
const input = document.getElementById("urlInput") || document.getElementById("heroInput");
const homeBtn = document.getElementById("homeBtn");
const loader = document.getElementById("loader");
const loaderLabel = document.getElementById("loaderLabel");
const welcome = document.getElementById("welcome");
const errorBar = document.getElementById("errorBar");
const heroForm = document.getElementById("heroForm");
const heroInput = document.getElementById("heroInput");

let readyPromise = null;
let frame = null;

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

  frame = controller.createFrame(iframe);
  return controller;
}

// Idempotent : les navigations suivantes reutilisent le meme controller et la
// meme frame. Un echec vide le cache pour qu'un nouvel essai reparte propre.
function ensureReady() {
  if (!readyPromise) {
    readyPromise = boot().catch(function (err) {
      readyPromise = null;
      frame = null;
      throw err;
    });
  }
  return readyPromise;
}

async function navigate(rawUrl) {
  const url = normalizeUrl(rawUrl !== undefined ? rawUrl : input.value);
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
  welcome.classList.add("hidden");
  setLoading(true, "Connexion au tunnel…");

  const ready = ensureReady();
  if (window.aproxyAds) {
    window.aproxyAds.interstitial(ready, { label: "Ouverture du site…" }).catch(function () {});
  }
  try {
    await ready;
  } catch (err) {
    setLoading(false);
    showError("Proxy indisponible : " + err.message);
    welcome.classList.remove("hidden");
    return;
  }

  setLoading(true, "Chargement…");
  frame.go(target);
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

if (homeBtn) {
  homeBtn.addEventListener("click", function () {
    iframe.src = "about:blank";
    setLoading(false);
    clearError();
    welcome.classList.remove("hidden");
    welcome.scrollTop = 0;
  });
}

iframe.addEventListener("load", function () {
  setLoading(false);
});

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
