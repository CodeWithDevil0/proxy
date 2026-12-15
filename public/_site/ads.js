// Publicité Adsterra sur les pages d'aproxy (jamais dans les pages proxifiées).
// La config vient du serveur (window.APROXY_ADS, voir adsHead dans server.js).
// Les annonces sont chargées d'office, sans bandeau de consentement.
//
// Zones posées dans les pages : <div class="apx-ad" data-ad-slot="...">
//   banner : 728x90 sur grand écran, 320x50 sinon
//   box    : 300x250
//   skyscraper : 160x600, au-dessus de 900 px de large seulement
//   native : bloc natif (un seul par page)
// Toutes les annonces : iframe /_site/slot/<taille|native>, en sandbox (voir
// SANDBOX) : elles ne peuvent pas changer l'adresse de la page d'aproxy, un clic
// ouvre un nouvel onglet.
// API pour les autres scripts :
//   window.aproxyAds.interstitial(promesse), appelée par mail-client.js
//     (création de boîte), chat-client.js (premier message d'une conversation)
//     et proxy-client.js (URL ou recherche envoyée) ;
//   window.aproxyAds.openDirectLink(), appelée par mail-client.js au clic sur
//     « Créer une adresse » : ouvre le lien direct (page /mail seulement).
(() => {
  const cfg = window.APROXY_ADS;
  if (!cfg) return;

  function hasBanner(size) {
    return Array.isArray(cfg.banners) && cfg.banners.indexOf(size) !== -1;
  }

  // Jamais allow-top-navigation : la pub remplacerait la page.
  const SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox";
  // Les bannières Adsterra écrivent dans une sous-iframe about:blank : sans
  // allow-same-origin, elles restent vides. Le bloc natif s'en passe.
  const BANNER_SANDBOX = SANDBOX + " allow-same-origin";
  const NATIVE_MAX_HEIGHT = 1600;

  function adFrame(name) {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", name === "native" ? SANDBOX : BANNER_SANDBOX);
    frame.src = "/_site/slot/" + name + "?v=" + cfg.v;
    frame.title = "Publicité";
    frame.setAttribute("scrolling", "no");
    frame.className = "apx-ad-frame";
    return frame;
  }

  function bannerFrame(size) {
    const parts = size.split("x");
    const frame = adFrame(size);
    frame.width = parts[0];
    frame.height = parts[1];
    frame.style.width = parts[0] + "px";
    frame.style.height = parts[1] + "px";
    return frame;
  }

  // Le bloc natif n'a pas de taille fixe : sa page envoie sa hauteur.
  function nativeFrame() {
    const frame = adFrame("native");
    frame.style.width = "100%";
    frame.style.height = "0px";
    window.addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow) return;
      const height = Number(event.data && event.data.apxAdHeight);
      if (!(height >= 0)) return;
      frame.style.height = Math.min(Math.ceil(height), NATIVE_MAX_HEIGHT) + "px";
    });
    return frame;
  }

  function fillSlot(slot) {
    if (slot.classList.contains("is-filled")) return;
    const kind = slot.getAttribute("data-ad-slot");
    if (kind === "banner") {
      const size = window.matchMedia("(min-width: 768px)").matches ? "728x90" : "320x50";
      if (!hasBanner(size)) return;
      slot.append(bannerFrame(size));
    } else if (kind === "box") {
      if (!hasBanner("300x250")) return;
      slot.append(bannerFrame("300x250"));
    } else if (kind === "skyscraper") {
      // FAQ en deux colonnes seulement au-dessus de 900 px (site.css).
      if (!hasBanner("160x600") || !window.matchMedia("(min-width: 901px)").matches) return;
      slot.append(bannerFrame("160x600"));
    } else if (kind === "native") {
      if (!cfg.native) return;
      slot.append(nativeFrame());
    } else {
      return;
    }
    slot.classList.add("is-filled");
  }

  // Lien direct : un onglet au plus toutes les 24 h par visiteur. À appeler
  // de façon synchrone dans le gestionnaire du clic, sinon le navigateur
  // bloque l'ouverture.
  const DIRECT_KEY = "aproxy.directLinkAt";
  const DIRECT_EVERY_MS = 24 * 60 * 60 * 1000;

  function openDirectLink() {
    if (!cfg.directLink) return;
    try {
      const last = Number(localStorage.getItem(DIRECT_KEY)) || 0;
      if (Date.now() - last < DIRECT_EVERY_MS) return;
      localStorage.setItem(DIRECT_KEY, String(Date.now()));
    } catch (e) {}
    window.open(cfg.directLink, "_blank", "noopener");
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Affiche une bannière 300x250 pendant `minMs`, puis rend le résultat de
  // `task`. La fenêtre n'attend jamais `task` (un modèle ou un site lent la
  // laisserait ouverte) ; elle se ferme plus tôt si `task` échoue.
  async function interstitial(task, options) {
    const opts = options || {};
    const minMs = opts.minMs || 5000;
    if (!hasBanner("300x250")) return task;

    const overlay = document.createElement("div");
    overlay.className = "apx-interstitial";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Publicité");
    const card = document.createElement("div");
    card.className = "apx-interstitial-card";
    const label = document.createElement("p");
    label.className = "apx-interstitial-label";
    label.textContent = opts.label || "Chargement…";
    const ad = document.createElement("div");
    ad.className = "apx-interstitial-ad";
    ad.append(bannerFrame("300x250"));
    const count = document.createElement("p");
    count.className = "apx-interstitial-count";
    card.append(label, ad, count);
    overlay.append(card);
    document.body.append(overlay);

    const end = Date.now() + minMs;
    const tick = () => {
      const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      count.textContent = "Publicité · encore " + left + " s";
    };
    tick();
    const timer = setInterval(tick, 250);
    const failed = new Promise((resolve) => Promise.resolve(task).catch(resolve));
    await Promise.race([wait(minMs), failed]);
    clearInterval(timer);
    overlay.remove();
    return task;
  }

  window.aproxyAds = { interstitial, openDirectLink };

  document.querySelectorAll("[data-ad-slot]").forEach(fillSlot);
})();
