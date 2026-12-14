// Publicité Adsterra sur les pages d'aproxy (jamais dans les pages proxifiées).
// La config vient du serveur (window.APROXY_ADS, voir adsHead dans server.js).
// Rien n'est chargé avant le consentement du visiteur ; le choix est gardé
// 6 mois dans localStorage, puis redemandé (recommandation CNIL).
//
// Zones posées dans les pages : <div class="apx-ad" data-ad-slot="...">
//   banner : 728x90 sur grand écran, 320x50 sinon
//   box    : 300x250
//   skyscraper : 160x600, au-dessus de 900 px de large seulement
//   native : bloc natif (un seul par page)
// Bannières : iframe /_site/slot/<taille>.
// API pour les autres scripts :
//   window.aproxyAds.interstitial(promesse), appelée par mail-client.js
//     (création de boîte) et proxy-client.js (URL ou recherche envoyée) ;
//   window.aproxyAds.openDirectLink(), appelée par mail-client.js au clic sur
//     « Créer une adresse » : ouvre le lien direct (page /mail seulement).
(() => {
  const cfg = window.APROXY_ADS;
  if (!cfg) return;

  const STORE_KEY = "aproxy.adsConsent";
  const MAX_AGE_MS = 182 * 24 * 60 * 60 * 1000;
  let loaded = false;

  function readConsent() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
      if (!saved || (saved.c !== "granted" && saved.c !== "denied")) return "";
      if (!(Date.now() - saved.t < MAX_AGE_MS)) return "";
      return saved.c;
    } catch (e) {
      return "";
    }
  }

  function writeConsent(choice) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ c: choice, t: Date.now() }));
    } catch (e) {}
  }

  function hasBanner(size) {
    return Array.isArray(cfg.banners) && cfg.banners.indexOf(size) !== -1;
  }

  function bannerFrame(size) {
    const parts = size.split("x");
    const frame = document.createElement("iframe");
    frame.src = "/_site/slot/" + size;
    frame.width = parts[0];
    frame.height = parts[1];
    frame.title = "Publicité";
    frame.setAttribute("scrolling", "no");
    frame.className = "apx-ad-frame";
    frame.style.width = parts[0] + "px";
    frame.style.height = parts[1] + "px";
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
      if (!cfg.native || document.getElementById(cfg.native.container)) return;
      const container = document.createElement("div");
      container.id = cfg.native.container;
      const script = document.createElement("script");
      script.async = true;
      script.setAttribute("data-cfasync", "false");
      script.src = cfg.native.src;
      slot.append(script, container);
    } else {
      return;
    }
    slot.classList.add("is-filled");
  }

  function loadAds() {
    if (loaded) return;
    loaded = true;
    document.querySelectorAll("[data-ad-slot]").forEach(fillSlot);
  }

  // Lien direct : un onglet au plus toutes les 24 h par visiteur. À appeler
  // de façon synchrone dans le gestionnaire du clic, sinon le navigateur
  // bloque l'ouverture.
  const DIRECT_KEY = "aproxy.directLinkAt";
  const DIRECT_EVERY_MS = 24 * 60 * 60 * 1000;

  function openDirectLink() {
    if (!cfg.directLink || readConsent() !== "granted") return;
    try {
      const last = Number(localStorage.getItem(DIRECT_KEY)) || 0;
      if (Date.now() - last < DIRECT_EVERY_MS) return;
      localStorage.setItem(DIRECT_KEY, String(Date.now()));
    } catch (e) {}
    window.open(cfg.directLink, "_blank", "noopener");
  }

  function showConsent() {
    if (document.getElementById("apxConsent")) return;
    const bar = document.createElement("div");
    bar.id = "apxConsent";
    bar.className = "apx-consent";
    bar.setAttribute("role", "dialog");
    bar.setAttribute("aria-label", "Publicité et cookies");
    bar.innerHTML =
      '<p>aproxy est gratuit grâce à la publicité. Avec votre accord, notre régie (Adsterra) ' +
      "et ses partenaires utilisent des cookies et des identifiants pour afficher et mesurer " +
      'des annonces. <a href="/confidentialite#publicite">En savoir plus</a></p>' +
      '<div class="apx-consent-actions">' +
      '<button class="btn" type="button" data-choice="denied">Refuser</button>' +
      '<button class="btn" type="button" data-choice="granted">Accepter</button>' +
      "</div>";
    bar.addEventListener("click", (event) => {
      const button = event.target.closest("[data-choice]");
      if (!button) return;
      const choice = button.getAttribute("data-choice");
      writeConsent(choice);
      bar.remove();
      if (choice === "granted") loadAds();
      else if (loaded) location.reload(); // retire les scripts déjà chargés
    });
    document.body.append(bar);
  }

  // Lien « Gérer les cookies » du pied de page.
  document.addEventListener("click", (event) => {
    const link = event.target.closest("[data-ads-consent]");
    if (!link) return;
    event.preventDefault();
    showConsent();
  });

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Affiche une bannière 300x250 pendant `task`, au moins `minMs`, puis rend
  // le résultat de `task`. Sans consentement : rend `task` tel quel.
  async function interstitial(task, options) {
    const opts = options || {};
    const minMs = opts.minMs || 5000;
    if (readConsent() !== "granted" || !hasBanner("300x250")) return task;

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
      count.textContent = left ? "Publicité · encore " + left + " s" : "Publicité · presque prêt…";
    };
    tick();
    const timer = setInterval(tick, 250);
    try {
      const results = await Promise.all([task, wait(minMs)]);
      return results[0];
    } finally {
      clearInterval(timer);
      overlay.remove();
    }
  }

  window.aproxyAds = { interstitial, openDirectLink };

  const consent = readConsent();
  if (consent === "granted") loadAds();
  else if (!consent) showConsent();
})();
