// Fait tourner l'extension Chess Advisor (public/extensions/chess/) sur chess.com
// ouvert dans le proxy. Charge par proxy-client.js seulement quand un onglet est
// sur chess.com.
//
// Un site ne peut pas installer d'extension Chrome. Mais l'iframe du proxy a la
// meme origine qu'aproxy : les scripts de l'extension tournent donc ici, dans la
// page d'aproxy, et recoivent le document de l'iframe. C'est l'equivalent du
// "monde isole" d'un content script, dans tous les navigateurs.
//
// Les fichiers de l'extension ne sont pas modifies : window, document, chrome…
// leur sont passes en parametres, ce qui permet aussi de tout arreter proprement.

const VERSION = new URL(import.meta.url).search;
const BASE = "/extensions/chess/";
const SCRIPTS = ["chess.global.js", "logic.js", "overlay.js", "content.js", "popup.js"];
const SETTINGS_KEY = "aproxy.chessSettings";

// Pages sans adversaire humain, ou l'analyse tourne. Ailleurs (parties en ligne,
// tournois, duels et classements de problemes), l'extension reste visible mais en
// pause : dans une partie contre quelqu'un, l'aide d'un moteur est de la triche.
const ALLOWED_PATH = new RegExp(
  "^/(?:[a-z]{2}(?:[-_][a-z]{2})?/)?(?:" +
    [
      "play/(?:computer|coach)",
      "game/computer",
      "practice",
      "analysis",
      "puzzles(?!/(?:battle|rush))",
      "lessons",
      "learn",
      "openings",
      "explorer",
      "endgames",
      "drills",
      "vision",
    ].join("|") +
    ")(?:/|$)",
  "i"
);

const instances = new Map(); // iframe -> { doc, stop }
const badges = new Map(); // iframe -> bouton "en pause"
let programPromise = null;

export function isChessHost(hostname) {
  return hostname === "chess.com" || hostname === "www.chess.com";
}

function loadProgram() {
  if (!programPromise) {
    programPromise = Promise.all(
      SCRIPTS.map(async (name) => {
        const res = await fetch(BASE + name + VERSION);
        if (!res.ok) throw new Error(name + " (HTTP " + res.status + ")");
        return res.text();
      })
    )
      .then(([chess, logic, overlay, content, popup]) => {
        const body = [
          "(function () {\n" + chess + "\n})();",
          "var Chess = globalThis.Chess;",
          logic,
          "var CCL = globalThis.CCL;",
          overlay,
          "var CCOverlay = globalThis.CCOverlay;",
          content,
          popup,
        ].join("\n;\n");
        return (env) => new Function(...Object.keys(env), body)(...Object.values(env));
      })
      .catch((err) => {
        programPromise = null;
        throw err;
      });
  }
  return programPromise;
}

// Vue d'un objet de l'iframe : ses methodes restent liees a l'objet reel, et les
// ecouteurs ajoutes par l'extension disparaissent avec elle.
function facade(real, overrides, signal) {
  const bound = new Map();
  overrides.addEventListener = (type, listener, options) =>
    real.addEventListener(type, listener, {
      ...(typeof options === "object" ? options : { capture: Boolean(options) }),
      signal,
    });
  return new Proxy(overrides, {
    get(target, prop) {
      if (prop in target) return target[prop];
      const value = Reflect.get(real, prop, real);
      if (typeof value !== "function") return value;
      if (!bound.has(prop)) bound.set(prop, value.bind(real));
      return bound.get(prop);
    },
  });
}

function readSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || undefined;
  } catch (e) {
    return undefined;
  }
}

// chrome.storage.local et chrome.runtime.getURL, les seules API utilisees.
// Les reglages sont gardes d'une visite a l'autre, pas l'etat du moteur.
function chromeShim() {
  const data = { ccSettings: readSettings() };
  const listeners = [];
  return {
    runtime: { getURL: (file) => location.origin + BASE + file },
    storage: {
      local: {
        get(keys, callback) {
          const out = {};
          for (const key of keys) if (data[key] !== undefined) out[key] = data[key];
          queueMicrotask(() => callback(out));
        },
        set(items) {
          const changes = {};
          for (const [key, value] of Object.entries(items)) {
            const newValue = structuredClone(value);
            changes[key] = { oldValue: data[key], newValue };
            data[key] = newValue;
          }
          if (items.ccSettings) {
            try {
              localStorage.setItem(SETTINGS_KEY, JSON.stringify(data.ccSettings));
            } catch (e) {
              // stockage refuse : reglages perdus a la fermeture
            }
          }
          queueMicrotask(() => listeners.forEach((listener) => listener(changes, "local")));
        },
      },
      onChanged: { addListener: (listener) => listeners.push(listener) },
    },
  };
}

function start(program, iframe, currentUrl) {
  const win = iframe.contentWindow;
  const doc = iframe.contentDocument;
  const abort = new AbortController();
  const timers = new Set();
  const workers = new Set();
  const blobs = new Set();
  const nodes = new Set();
  const scope = {};

  const body = facade(doc.body, {
    append(...items) {
      items.forEach((item) => nodes.add(item));
      doc.body.append(...items);
    },
  }, abort.signal);
  const documentView = facade(doc, { body }, abort.signal);
  const windowView = facade(win, scope, abort.signal);

  const env = {
    window: windowView,
    globalThis: scope,
    document: documentView,
    navigator: win.navigator,
    location: {
      get href() { return currentUrl(); },
      get protocol() { return new URL(currentUrl()).protocol; },
    },
    chrome: chromeShim(),
    setInterval(fn, ms) {
      const id = window.setInterval(fn, ms);
      timers.add(id);
      return id;
    },
    setTimeout(fn, ms) {
      if (abort.signal.aborted) return 0;
      const id = window.setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
      return id;
    },
    // view doit etre une vraie fenetre, pas la vue passee a l'extension.
    PointerEvent: class extends PointerEvent {
      constructor(type, init) { super(type, { ...init, view: win }); }
    },
    MouseEvent: class extends MouseEvent {
      constructor(type, init) { super(type, { ...init, view: win }); }
    },
    Worker: class extends Worker {
      constructor(url) {
        super(url);
        workers.add(this);
        // Extension arretee pendant le telechargement du moteur.
        if (abort.signal.aborted) this.terminate();
      }
    },
    URL: {
      createObjectURL(blob) {
        const url = URL.createObjectURL(blob);
        if (abort.signal.aborted) URL.revokeObjectURL(url);
        else blobs.add(url);
        return url;
      },
    },
  };

  function stop() {
    abort.abort();
    timers.forEach((id) => window.clearTimeout(id));
    workers.forEach((worker) => worker.terminate());
    blobs.forEach((url) => URL.revokeObjectURL(url)); // dont le reseau NNUE, 40 Mo
    try {
      nodes.forEach((node) => node.remove());
      doc.querySelectorAll("svg.cc-overlay, #cc-overlay-hud, #cc-overlay-style").forEach((el) => el.remove());
    } catch (e) {
      // page deja dechargee
    }
  }

  try {
    program(env);
  } catch (err) {
    stop();
    throw err;
  }
  return { doc, stop };
}

// A travers le proxy, chess.com n'affiche parfois ni les cases ni les pieces :
// les elements sont la, sans leur image de fond. On la pose alors nous-memes, avec
// le theme par defaut du site, sur tout chess.com. Un plateau qui s'affiche deja
// n'est pas touche.
const THEMES = "https://images.chesscomfiles.com/chess-themes/";
const BOARD = "wc-chess-board, chess-board";
const REPAIR_DELAY_MS = 1500; // laisse le site poser son propre theme
const repairs = new WeakMap(); // document -> { since, board, pieces }

function repairCss(part) {
  const image = (file) => "{background-image:url(" + THEMES + file + ") !important;" +
    "background-size:100% 100% !important;background-repeat:no-repeat !important}";
  if (part === "board") return "wc-chess-board,chess-board" + image("boards/green/150.png");
  let css = "";
  for (const color of "wb") {
    for (const kind of "prnbqk") {
      const code = color + kind;
      css += ".piece." + code + ",.promotion-piece." + code + image("pieces/neo/150/" + code + ".png");
    }
  }
  return css;
}

function backgroundWorks(element) {
  const match = /url\("(.+?)"\)/.exec(getComputedStyle(element).backgroundImage);
  if (!match) return Promise.resolve(false);
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = match[1];
  });
}

async function repairBoard(doc) {
  const board = doc && [...doc.querySelectorAll(BOARD)].find((el) => el.getBoundingClientRect().width > 100);
  if (!board) return;
  let state = repairs.get(doc);
  if (!state) repairs.set(doc, (state = { since: Date.now() }));
  if (Date.now() - state.since < REPAIR_DELAY_MS) return;
  const piece = [...board.querySelectorAll(".piece")].find((el) => /(?:^| )[wb][prnbqk](?: |$)/.test(el.className));
  for (const [part, element] of [["board", board], ["pieces", piece]]) {
    if (state[part] || !element) continue;
    state[part] = true; // une seule verification par page
    if (await backgroundWorks(element)) continue;
    console.info("[aproxy] chess.com : image manquante, redessinee :", part, getComputedStyle(element).backgroundImage);
    // textContent de l'iframe : Scramjet fait passer ces adresses par le proxy.
    const style = doc.createElement("style");
    style.textContent = repairCss(part);
    doc.head.append(style);
  }
}

// Bouton affiche sur les pages de chess.com ou l'analyse est en pause : il dit
// pourquoi et mene a celles ou elle marche.
function createBadge(iframe, open) {
  const badge = document.createElement("div");
  badge.className = "chess-badge";
  badge.innerHTML =
    '<div class="chess-badge-panel" hidden><strong>Chess Advisor est en pause ici</strong>' +
    "<p>Il donne les meilleurs coups contre l’ordinateur, sur les problèmes et en analyse, " +
    "pas dans les parties contre de vrais joueurs.</p>" +
    '<button type="button" data-path="/play/computer">Jouer contre l’ordinateur</button>' +
    '<button type="button" data-path="/analysis">Ouvrir l’analyse</button></div>' +
    '<button type="button" class="chess-badge-toggle" aria-expanded="false">' +
    '<span aria-hidden="true">♞</span> Chess Advisor · en pause</button>';
  const panel = badge.querySelector(".chess-badge-panel");
  const toggle = badge.querySelector(".chess-badge-toggle");
  const show = (visible) => {
    panel.hidden = !visible;
    toggle.setAttribute("aria-expanded", String(visible));
  };
  toggle.addEventListener("click", () => show(panel.hidden));
  for (const button of panel.querySelectorAll("button")) {
    button.addEventListener("click", () => {
      show(false);
      open("https://www.chess.com" + button.dataset.path);
    });
  }
  iframe.parentElement.append(badge);
  return badge;
}

function updateBadge(iframe, onChess, open) {
  const visible = onChess && !instances.has(iframe) && iframe.classList.contains("is-active");
  let badge = badges.get(iframe);
  if (!badge) {
    if (!visible) return;
    badge = createBadge(iframe, open);
    badges.set(iframe, badge);
  }
  badge.hidden = !visible;
}

function stopInstance(iframe) {
  const instance = instances.get(iframe);
  if (!instance) return;
  instances.delete(iframe);
  instance.stop();
}

// Onglet ferme.
export function stop(iframe) {
  stopInstance(iframe);
  const badge = badges.get(iframe);
  if (badge) badge.remove();
  badges.delete(iframe);
}

// Appele regulierement par proxy-client.js. currentUrl() rend l'adresse reelle de
// l'onglet (null si elle est illisible), open(url) y ouvre une autre page.
// chess.com change de page sans recharger : il faut pouvoir demarrer et arreter
// en cours de route.
export async function sync(iframe, currentUrl, open) {
  const page = () => {
    const url = currentUrl() && new URL(currentUrl());
    return url && isChessHost(url.hostname) ? url.pathname : null;
  };
  const allowed = () => ALLOWED_PATH.test(page() || "");
  const running = instances.get(iframe);
  if (running && (running.doc !== iframe.contentDocument || !allowed())) stopInstance(iframe);

  if (!instances.has(iframe) && allowed()) {
    const program = await loadProgram();
    const doc = iframe.contentDocument;
    if (!iframe.isConnected) return;
    if (!instances.has(iframe) && allowed() && doc && doc.body && doc.readyState !== "loading") {
      instances.set(iframe, start(program, iframe, () => currentUrl() || "about:blank"));
    }
  }
  updateBadge(iframe, page() !== null && !allowed(), open);
  if (page() !== null) await repairBoard(iframe.contentDocument);
}
