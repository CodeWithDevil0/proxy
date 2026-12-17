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

// Pages sans adversaire humain : ordinateur, coach, entrainement, analyse. Dans
// une partie contre quelqu'un, l'aide d'un moteur est de la triche.
const ALLOWED_PATH =
  /^\/(?:[a-z]{2}(?:[-_][a-z]{2})?\/)?(?:play\/(?:computer|coach)|game\/computer|practice|analysis)(?:\/|$)/i;

const instances = new Map(); // iframe -> { doc, stop }
const announced = new WeakSet();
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

function announce(iframe) {
  if (announced.has(iframe)) return;
  announced.add(iframe);
  const note = document.createElement("div");
  note.className = "proxy-extension-note";
  note.setAttribute("role", "status");
  note.textContent = "♞ Chess Advisor s’active contre l’ordinateur et en analyse.";
  iframe.parentElement.append(note);
  window.setTimeout(() => note.remove(), 8000);
}

export function stop(iframe) {
  const instance = instances.get(iframe);
  if (!instance) return;
  instances.delete(iframe);
  instance.stop();
}

// Appele regulierement par proxy-client.js avec l'adresse reelle de l'onglet
// (null si elle est illisible). chess.com change de page sans recharger : il
// faut pouvoir demarrer et arreter en cours de route.
export async function sync(iframe, currentUrl) {
  const allowed = () => {
    const url = currentUrl();
    return Boolean(url) && isChessHost(new URL(url).hostname) && ALLOWED_PATH.test(new URL(url).pathname);
  };
  const running = instances.get(iframe);
  if (running && (running.doc !== iframe.contentDocument || !allowed())) stop(iframe);

  if (currentUrl() && isChessHost(new URL(currentUrl()).hostname)) announce(iframe);
  if (instances.has(iframe) || !allowed()) return;

  const program = await loadProgram();
  const doc = iframe.contentDocument;
  if (instances.has(iframe) || !iframe.isConnected || !allowed()) return;
  if (!doc || !doc.body || doc.readyState === "loading") return;
  instances.set(iframe, start(program, iframe, () => currentUrl() || "about:blank"));
}
