// Execute en tete de chaque page proxifiee, avant ses propres scripts : le
// serveur le place devant controller.inject.js (route /controller/aproxy.inject.js).
//
// View Transitions desactivees. Sur youtube.com/watch, le lecteur lance
// document.startViewTransition() ; dans l'iframe du proxy, Chrome et Edge
// (>= 158) tombent alors sur un CHECK du compositor :
//   cc::draw_property_utils::UpdateRenderTarget (draw_property_utils.cc:792)
//   CHECK(!resource_to_node.contains(node.view_transition_element_resource_id))
// et l'onglet meurt avec STATUS_BREAKPOINT. Sans l'API, les sites detectent son
// absence et changent de vue sans animation.
(function () {
  try {
    if (typeof Document !== "undefined" && "startViewTransition" in Document.prototype) {
      delete Document.prototype.startViewTransition;
    }
  } catch (e) {}
})();

// CSS ajoute par noeud texte : style.append(document.createTextNode(css)).
// Scramjet reecrit les url(...) passees par textContent, innerHTML ou
// insertRule, mais pas celles-la : une adresse relative vise alors aproxy au lieu
// du site (404). On reecrit donc le texte du noeud sur place, avant l'affichage,
// sans remplacer le noeud, que la page peut garder en reference.
(function () {
  if (typeof Document === "undefined" || typeof MutationObserver === "undefined") return;
  const rawText = Object.getOwnPropertyDescriptor(Node.prototype, "textContent").get;
  const NEEDS_REWRITE = /url\((?!\s*["']?\s*(?:data:|blob:|#))|@import/i;
  const PROXIED = "/~/sj/";

  // Le textContent d'un <style>, intercepte par Scramjet, fait la reecriture ;
  // l'accesseur d'origine, garde ci-dessus, donne le resultat.
  function rewrite(css) {
    const scratch = document.createElement("style");
    scratch.textContent = css;
    return rawText.call(scratch);
  }

  function fixText(node) {
    const css = node.data;
    if (!NEEDS_REWRITE.test(css) || css.includes(PROXIED)) return;
    const out = rewrite(css);
    if (out !== css) node.data = out;
  }

  function fixStyle(style) {
    for (let node = style.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 3) fixText(node);
    }
  }

  const isStyle = (node) => Boolean(node) && node.localName === "style";

  const observer = new MutationObserver(function (records) {
    for (const record of records) {
      try {
        if (record.type === "characterData") {
          if (isStyle(record.target.parentNode)) fixText(record.target);
        } else if (isStyle(record.target)) {
          fixStyle(record.target);
        } else {
          for (const node of record.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (isStyle(node)) fixStyle(node);
            else if (node.firstElementChild) {
              for (const style of node.getElementsByTagName("style")) fixStyle(style);
            }
          }
        }
      } catch (e) {}
    }
  });
  const WATCH = { childList: true, subtree: true, characterData: true };
  observer.observe(document, WATCH);

  // Un shadow root n'est pas couvert par l'observation du document.
  const attachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function () {
    const root = attachShadow.apply(this, arguments);
    observer.observe(root, WATCH);
    return root;
  };
})();