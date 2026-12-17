// aproxy — animations de l'interface : révélation au défilement, projecteur sur
// les cartes, boutons magnétiques, ouverture douce de la FAQ, barre de lecture
// des pages de contenu. Chargé en "defer" : le DOM est prêt à l'exécution.
// Tout est désactivé si le système demande moins d'animations.
(function () {
  "use strict";

  var root = document.documentElement;
  root.classList.add("js");

  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var canHover = window.matchMedia("(hover: hover)").matches;

  // Les enfants d'un [data-stagger] apparaissent l'un après l'autre.
  function initStagger() {
    var groups = document.querySelectorAll("[data-stagger]");
    for (var g = 0; g < groups.length; g++) {
      var children = groups[g].children;
      for (var i = 0; i < children.length; i++) {
        children[i].style.setProperty("--i", String(i));
        if (!children[i].hasAttribute("data-reveal")) children[i].setAttribute("data-reveal", "");
      }
    }
  }

  // Sur les pages de contenu, les blocs de l'article apparaissent au défilement.
  function markProse() {
    if (!document.body.classList.contains("page")) return;
    var blocks = document.querySelectorAll(".prose > h2, .prose > .toc, .prose > .note, .prose > .table-wrap");
    for (var i = 0; i < blocks.length; i++) blocks[i].setAttribute("data-reveal", "");
  }

  function initReveal() {
    var items = document.querySelectorAll("[data-reveal]");
    if (reduce || !("IntersectionObserver" in window)) {
      for (var i = 0; i < items.length; i++) items[i].classList.add("is-in");
      return;
    }
    var io = new IntersectionObserver(
      function (entries) {
        for (var e = 0; e < entries.length; e++) {
          if (entries[e].isIntersecting) {
            entries[e].target.classList.add("is-in");
            io.unobserve(entries[e].target);
          }
        }
      },
      { threshold: 0.12, rootMargin: "0px 0px -6% 0px" }
    );
    for (var j = 0; j < items.length; j++) io.observe(items[j]);
  }

  // Halo rouge qui suit le pointeur sur les cartes.
  function initSpotlight() {
    if (!canHover) return;
    var cards = document.querySelectorAll(".card");
    for (var i = 0; i < cards.length; i++) {
      cards[i].addEventListener("pointermove", function (ev) {
        var r = this.getBoundingClientRect();
        this.style.setProperty("--mx", ev.clientX - r.left + "px");
        this.style.setProperty("--my", ev.clientY - r.top + "px");
      });
    }
  }

  // Les boutons [data-magnetic] glissent légèrement vers le pointeur.
  function initMagnetic() {
    if (reduce || !canHover) return;
    var els = document.querySelectorAll("[data-magnetic]");
    for (var i = 0; i < els.length; i++) {
      els[i].addEventListener("pointermove", function (ev) {
        var r = this.getBoundingClientRect();
        var x = (ev.clientX - r.left - r.width / 2) / r.width;
        var y = (ev.clientY - r.top - r.height / 2) / r.height;
        this.style.transform = "translate(" + (x * 10).toFixed(1) + "px," + (y * 8).toFixed(1) + "px)";
      });
      els[i].addEventListener("pointerleave", function () {
        this.style.transform = "";
      });
    }
  }

  // Réponse de la FAQ qui glisse en s'ouvrant.
  function initFaq() {
    if (reduce || !Element.prototype.animate) return;
    var items = document.querySelectorAll(".faq details");
    for (var i = 0; i < items.length; i++) {
      items[i].addEventListener("toggle", function () {
        if (!this.open) return;
        var p = this.querySelector("p");
        if (!p) return;
        p.animate(
          [
            { opacity: 0, transform: "translateY(-8px)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 420, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }
        );
      });
    }
  }

  // Barre rouge de progression de lecture en haut des pages de contenu.
  function initReadProgress() {
    if (!document.body.classList.contains("page")) return;
    var bar = document.createElement("div");
    bar.className = "read-progress";
    document.body.appendChild(bar);
    var ticking = false;
    function update() {
      ticking = false;
      var max = document.documentElement.scrollHeight - window.innerHeight;
      var ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      bar.style.transform = "scaleX(" + ratio.toFixed(4) + ")";
    }
    function onScroll() {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(update);
      }
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    update();
  }

  initStagger();
  markProse();
  initReveal();
  initSpotlight();
  initMagnetic();
  initFaq();
  initReadProgress();
})();
