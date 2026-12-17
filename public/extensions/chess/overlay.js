/*
 * overlay.js — rendu graphique sur l'échiquier chess.com.
 *
 * Injecte un <svg> (viewBox 0 0 800 800, 100px/case) à l'intérieur de
 * wc-chess-board (position:relative) :
 *   - flèche(s) du/des meilleur(s) coup(s), la meilleure animée (pointillés
 *     qui défilent = la « trace »)
 *   - halo pulsant sur la pièce à bouger (le « ping »)
 *   - surbrillance douce de la case d'arrivée
 *   - étiquette SAN sur la case de destination
 *   - HUD (score, profondeur, variante) en coin haut-gauche
 * Tout est en pointer-events:none : ne bloque jamais les interactions.
 */
(function (root) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var STYLE_ID = 'cc-overlay-style';
  var HUD_ID = 'cc-overlay-hud';

  var COLORS = ['#ff4d4d', '#4d9fff', '#ffc94d'];

  var CSS = [
    '#STYLE_ID { position:absolute; inset:0; width:100%; height:100%;',
    '  pointer-events:none; z-index:60; overflow:visible; }',
    '@keyframes ccPing {',
    '  0%,100% { transform:scale(.94); opacity:.82; }',
    '  50% { transform:scale(1); opacity:1; }',
    '}',
    '@media (prefers-reduced-motion:no-preference) {',
    '  .cc-ping { animation:ccPing 1.65s ease-in-out infinite;',
    '    transform-origin:center; transform-box:fill-box; }',
    '}',
    '@keyframes ccDash { to { stroke-dashoffset: -60; } }',
    '@media (prefers-reduced-motion: no-preference) { .cc-trace { animation: ccDash 1.1s linear infinite; } }',
    '#HUD_ID { position:absolute; top:8px; left:8px; z-index:61;',
    '  pointer-events:none; font:600 12px/1.45 system-ui,Segoe UI,sans-serif;',
    '  color:#fff; background:rgba(15,17,22,.78); border:1px solid rgba(255,255,255,.14);',
    '  padding:5px 9px; border-radius:7px; white-space:nowrap;',
    '  text-shadow:0 1px 2px rgba(0,0,0,.6); backdrop-filter:blur(2px); }',
    '#HUD_ID .cc-ev { font-size:14px; font-weight:800; }',
    '#HUD_ID .cc-line { opacity:.85; font-weight:500; }',
    '#HUD_ID .cc-depth { opacity:.6; font-weight:500; }'
  ].join('\n').replace(/#STYLE_ID/g, STYLE_ID).replace(/#HUD_ID/g, HUD_ID);

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  function el(tag, attrs) {
    var e = document.createElementNS(SVG_NS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }

  function ensureSvg(board) {
    ensureStyle();
    var svg = board.querySelector('svg.' + 'cc-overlay');
    if (!svg) {
      svg = el('svg', {
        'class': 'cc-overlay',
        viewBox: '0 0 800 800',
        preserveAspectRatio: 'none'
      });
      board.appendChild(svg);
    }
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    return svg;
  }

  function ensureHud(board) {
    ensureStyle();
    var hud = document.getElementById(HUD_ID);
    if (hud && hud.parentElement !== board) { hud.remove(); hud = null; }
    if (!hud) {
      hud = document.createElement('div');
      hud.id = HUD_ID;
      board.appendChild(hud);
    }
    hud.innerHTML = '';
    return hud;
  }

  function arrow(svg, from, to, color, opts) {
    var dx = to.x - from.x, dy = to.y - from.y;
    var length = Math.hypot(dx, dy);
    if (length < 70) return;
    var group = el('g', {
      transform: 'translate(' + from.x + ' ' + from.y + ') rotate(' +
        Math.atan2(dy, dx) * 180 / Math.PI + ')',
      opacity: opts.opacity
    });
    // Silhouette continue avec départ arrondi et pointe légèrement incurvée.
    var tip = length - 5, neck = tip - (opts.primary ? 31 : 25);
    var r = opts.primary ? 9 : 6, wing = r * 2.4;
    var path = [
      'M 36', -r, 'H', neck,
      'l -4', r-wing, 'Q', neck-5, -wing-4, neck, -wing,
      'L', tip-2, -2, 'q 4 2 0 4',
      'L', neck, wing, 'Q', neck-5, wing+4, neck-4, wing,
      'L', neck, r, 'H 36 A', r, r, '0 0 1 36', -r, 'Z'
    ].join(' ');
    group.appendChild(el('path', {
      d: path, fill: color, stroke: '#172126',
      'stroke-width': opts.primary ? 3.5 : 2.5, 'stroke-linejoin': 'round'
    }));
    if (opts.trace) {
      group.appendChild(el('line', {
        x1: 36, x2: neck+3, y1: 0, y2: 0, stroke: '#fff',
        'stroke-width': 4, 'stroke-linecap': 'round', opacity: .68,
        'stroke-dasharray': '12 48', 'class': 'cc-trace'
      }));
    }
    svg.appendChild(group);
  }

  function ping(svg, center, color, fixed) {
    var anchor = el('g', { transform: 'translate(' + center.x + ' ' + center.y + ')' });
    var frame = el('g', { 'class': fixed ? 'cc-target' : 'cc-ping', fill: 'none', 'stroke-linecap': 'round' });
    // Four rounded corners leave the piece and arrow shaft visible.
    for (var angle = 0; angle < 360; angle += 90) {
      var corner = el('g', { transform: 'rotate(' + angle + ')' });
      var shape = 'M 19 -43 H 29 Q 43 -43 43 -29 V -19';
      corner.appendChild(el('path', { d: shape, stroke: '#172126', 'stroke-width': 10 }));
      corner.appendChild(el('path', { d: shape, stroke: color, 'stroke-width': 6 }));
      corner.appendChild(el('path', {
        d: 'M 29 -43 Q 43 -43 43 -29', stroke: '#fff', 'stroke-width': 2, opacity: .65
      }));
      frame.appendChild(corner);
    }
    anchor.appendChild(frame);
    svg.appendChild(anchor);
  }

  function squareGlow(svg, origin, color) {
    svg.appendChild(el('rect', {
      x: origin.x + 4, y: origin.y + 4, width: 92, height: 92, rx: 10,
      fill: color, opacity: 0.22
    }));
  }

  function sanLabel(svg, center, text, from) {
    var w = Math.min(90, 22 + text.length * 15);
    var y = center.y + (from && from.y < center.y ? 29 : -29);
    var g = el('g', { transform: 'translate(' + center.x + ' ' + y + ')' });
    g.appendChild(el('rect', {
      x: -w / 2, y: -15, width: w, height: 36, rx: 11,
      fill: '#101719', opacity: .24
    }));
    g.appendChild(el('rect', {
      x: -w / 2, y: -18, width: w, height: 36, rx: 11, fill: '#192126'
    }));
    var t = el('text', {
      x: 0, y: 0, 'dominant-baseline': 'central',
      'text-anchor': 'middle', fill: '#fff',
      'font-size': 23, 'font-weight': 700,
      'font-family': 'Segoe UI,system-ui,sans-serif'
    });
    if (text.length > 4) {
      t.setAttribute('textLength', w - 22);
      t.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
    t.textContent = text;
    g.appendChild(t);
    svg.appendChild(g);
  }

  function setHud(board, html) {
    var hud = ensureHud(board);
    if (html == null) { hud.style.display = 'none'; return; }
    hud.style.display = '';
    hud.innerHTML = html;
  }

  function clearHud(board) {
    var hud = board.querySelector('#' + HUD_ID) || document.getElementById(HUD_ID);
    if (hud) { hud.innerHTML = ''; hud.style.display = 'none'; }
  }

  // results : [{san, from, to, scoreText, pvSan[], depth}]
  function render(board, results, flipped, opts) {
    opts = opts || {};
    if (!results || !results.length) { clear(board); return; }
    var svg = ensureSvg(board);
    var best = results[0];

    // surbrillance + ping sur la case de départ du meilleur coup
    if (best.from) {
      var fo = CCL.squareOrigin(best.from, flipped);
      if (fo) squareGlow(svg, fo, COLORS[0]);
      var fc = CCL.squareCenter(best.from, flipped);
      if (fc) ping(svg, fc, COLORS[0]);
    }

    // flèches (la meilleure = trace animée)
    for (var i = Math.min(results.length, COLORS.length) - 1; i >= 0; i--) {
      var r = results[i];
      if (!r.from || !r.to) continue;
      var a = CCL.squareCenter(r.from, flipped);
      var b = CCL.squareCenter(r.to, flipped);
      if (!a || !b) continue;
      // raccourcir le départ pour partir du bord de la case
      arrow(svg, a, b, COLORS[i], {
        primary: i === 0,
        opacity: i === 0 ? 0.96 : 0.72,
        trace: i === 0 && opts.trace !== false
      });
    }

    // case d'arrivée + étiquette SAN du meilleur coup
    var tc = best.to && CCL.squareCenter(best.to, flipped);
    if (tc) ping(svg, tc, '#bd303b', true);
    if (best.to && opts.showSan !== false) {
      if (tc && best.san) sanLabel(svg, tc, best.san, CCL.squareCenter(best.from, flipped));
    } else if (best.to) {
      var to2 = CCL.squareOrigin(best.to, flipped);
      if (to2) squareGlow(svg, to2, COLORS[0]);
    }
  }

  function clear(board) {
    if (!board) return;
    var svg = board.querySelector('svg.cc-overlay');
    if (svg) while (svg.firstChild) svg.removeChild(svg.firstChild);
    clearHud(board);
  }

  // HUD : {evalText, depth, line} — html construit par content.js
  function hud(board, data) {
    if (!data) { clearHud(board); return; }
    var html =
      '<span class="cc-ev">' + esc(data.evalText) + '</span> ' +
      '<span class="cc-depth">· d' + esc(String(data.depth)) + '</span>' +
      (data.line ? '<div class="cc-line">' + esc(data.line) + '</div>' : '');
    setHud(board, html);
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  root.CCOverlay = {
    render: render,
    clear: clear,
    hud: hud,
    COLORS: COLORS
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
