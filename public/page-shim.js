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
