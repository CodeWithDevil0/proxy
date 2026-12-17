/*
 * lib/logic.js — logique pure (aucune dépendance DOM/chrome).
 * Exposé sous self.CCL, testable sous Node via globalThis.
 *
 * Responsabilités :
 *  - sanitation des SAN issus de la liste de coups chess.com
 *  - reconstruction de partie (replay) + synchronisation position <-> SAN
 *  - placement (pieces DOM -> {square: code}) et inverse (FEN)
 *  - détection de coup par diff de placement (sans liste de coups)
 *  - géométrie des cases pour le overlay (repère 800x800)
 *  - formatage des scores UCI
 */
(function (root) {
  'use strict';

  var FILES = 'abcdefgh';

  // ------------------------------------------------------------------
  // SAN
  // ------------------------------------------------------------------

  // Nettoie le texte d'un noeud .node de chess.com.
  // Retourne : {san:'e4'} | {result:true} | null (illisible)
  function nodeSan(node) {
    var text = node.textContent.replace(/[♔♕♖♗♘♙♚♛♜♝♞♟]/g, function (piece) {
      return 'KQRBN KQRBN '['♔♕♖♗♘♙♚♛♜♝♞♟'.indexOf(piece)];
    });
    var item = cleanSan(text);
    if (!item || !item.san || /^[KQRBNO]/.test(item.san) || item.san.includes('=')) return item;
    var icon = node.querySelector('[data-figurine],[data-piece],.icon-font-chess,.figurine,svg,img');
    if (!icon) return item;
    var names = {knight:'N',cavalier:'N',bishop:'B',fou:'B',king:'K',roi:'K',queen:'Q',dame:'Q',rook:'R',tour:'R'};
    for (var attr of ['data-figurine','data-piece','aria-label','alt','title','class']) {
      var value = (icon.getAttribute(attr) || '').trim();
      var id = /^[wb]?([kqrbn])$/i.exec(value);
      var name = value.toLowerCase().split(/[^a-z]+/).find(function (word) {
        return Object.prototype.hasOwnProperty.call(names,word);
      });
      if (id || name) return {san:(id ? id[1].toUpperCase() : names[name]) + item.san};
    }
    return item;
  }

  // Repair a missing figurine only when a legal move reproduces the observed board.
  function restorePieces(items, pl, cache) {
    if (!items.length || items.some(function (i) { return !i || !i.san; })) return items;
    var raw = items.map(function (i) { return i.san; });
    var n = raw.length;
    var corrected = items.slice();
    var prefix = true;
    for (var i = 0; i < n; i++) {
      if (cache.raw[i] !== raw[i]) prefix = false;
      if (prefix && cache.fixed[i]) corrected[i] = cache.fixed[i];
    }
    var key = raw.join(' ') + '|' + placementFen(pl);
    if (cache.key === key) return cache.output;
    var last = raw[n-1];
    if (/^[a-h][1-8][+#]?$/.test(last)) {
      var game = replaySan(corrected.slice(0,n-1));
      if (game && game.history().length === n-1) {
        var target = placementFen(pl);
        for (var m of game.moves({verbose:true})) {
          if (m.to !== last.slice(0,2) || m.captured) continue;
          game.move(m.san);
          var match = placementFen(gamePlacement(game)) === target;
          game.undo();
          if (match) { corrected[n-1] = {san:m.san}; break; }
        }
      }
    }
    cache.raw = raw;
    cache.fixed = corrected;
    cache.key = key;
    cache.output = corrected;
    return corrected;
  }

  function cleanSan(raw) {
    if (raw == null) return null;
    var s = String(raw).replace(/\u00a0/g, ' ').trim();
    if (!s) return null;

    // marqueurs de résultat (jamais « 0-0 » : ce n'est pas un score d'échecs)
    if (/^(1\s*[-–]\s*0|0\s*[-–]\s*1)$/.test(s)) return { result: true };
    if (/^(½\s*[-–]\s*½|1\/2\s*[-–]\s*1\/2|0\.5\s*[-–]\s*0\.5)$/.test(s)) return { result: true };

    s = s.replace(/^\d+\.+\s*/, '');     // "1." "1..."
    s = s.replace(/^\d+\s+/, '');        // "1 e4"
    s = s.replace(/[!?]+/g, '');         // annotations "e4!" "Nf3!?"
    s = s.replace(/\s*e\.?p\.?$/i, '');  // "exd5 e.p."
    s = s.replace(/\s+/g, '');

    // zéros pour les roques : "0-0" -> "O-O"
    s = s.replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O');
    s = s.replace(/^o-o-o/, 'O-O-O').replace(/^o-o/, 'O-O');

    var m = s.match(/^([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O-O[+#]?|O-O[+#]?)/);
    if (m && m[1]) return { san: m[1] };
    return null;
  }

  // ------------------------------------------------------------------
  // Placement <-> FEN
  // ------------------------------------------------------------------

  // pl : { 'e1': 'wk', 'd7': 'bp', ... }  (code = couleur + type)
  function placementFen(pl) {
    var lines = [];
    for (var r = 8; r >= 1; r--) {
      var line = '', empty = 0;
      for (var f = 0; f < 8; f++) {
        var pc = pl[FILES[f] + r];
        if (pc) {
          if (empty) { line += empty; empty = 0; }
          line += pc[0] === 'w' ? pc[1].toUpperCase() : pc[1];
        } else empty++;
      }
      if (empty) line += empty;
      lines.push(line);
    }
    return lines.join('/');
  }

  var START_PLACEMENT_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

  // roques heuristic quand on n'a pas d'historique
  function castleHeuristic(pl) {
    var c = '';
    if (pl.e1 === 'wk') {
      if (pl.h1 === 'wr') c += 'K';
      if (pl.a1 === 'wr') c += 'Q';
    }
    if (pl.e8 === 'bk') {
      if (pl.h8 === 'br') c += 'k';
      if (pl.a8 === 'br') c += 'q';
    }
    return c || '-';
  }

  // Placement -> partie jouable. highlightsTo = case d'arrivée du dernier
  // coup (pour deviner le trait en l'absence d'historique).
  function gameFromPlacement(pl, turn, highlightsTo) {
    var t = turn;
    if (!t) {
      t = 'w';
      if (highlightsTo && pl[highlightsTo]) {
        t = pl[highlightsTo][0] === 'w' ? 'b' : 'w';
      }
    }
    var fen = placementFen(pl) + ' ' + t + ' ' + castleHeuristic(pl) + ' - 0 1';
    try { return new root.Chess(fen); } catch (e) { return null; }
  }

  // ------------------------------------------------------------------
  // Replay SAN
  // ------------------------------------------------------------------

  // sans : array de {san}|{result}|null. Retourne Chess ou null.
  function replaySan(sans) {
    var g;
    try { g = new root.Chess(); } catch (e) { return null; }
    for (var i = 0; i < sans.length; i++) {
      var item = sans[i];
      if (!item) return i === 0 ? null : g;
      if (item.result) return g;
      if (!applySan(g, item.san)) return i === 0 ? null : g;
    }
    return g;
  }

  // Joue un SAN ; retente sans +/- si besoin. true si le coup est joué.
  function applySan(g, san) {
    try { if (g.move(san)) return true; } catch (e) { /* retry */ }
    var stripped = san.replace(/[+#]+$/, '');
    if (stripped !== san) {
      try { if (g.move(stripped)) return true; } catch (e) { /* nope */ }
    }
    return false;
  }

  // ------------------------------------------------------------------
  // Synchronisation SAN + placement (gère la navigation dans l'historique)
  // ------------------------------------------------------------------
  // cache : { sans, game, applied } — muté.
  // Retourne la Chess correspondant au placement affiché, ou null.
  function syncBySan(sans, pl, cache) {
    var target = placementFen(pl);

    if (cache && cache.game && cache.sans === sans) {
      if (placementFen(gamePlacement(cache.game)) === target) return cache.game;
      // un coup vient d'être joué : tente d'avancer d'une plie
      if (cache.applied < sans.length) {
        var next = sans[cache.applied];
        if (next && next.san) {
          var g2 = cloneGame(cache.game);
          if (g2 && applySan(g2, next.san)) {
            if (placementFen(gamePlacement(g2)) === target) {
              cache.game = g2;
              cache.applied++;
              return g2;
            }
          }
        }
      }
      // sinon : rescann (retour dans l'historique, saut, animation…)
    }

    var g = null;
    try { g = new root.Chess(); } catch (e) { return null; }
    if (placementFen(gamePlacement(g)) === target) {
      commitScan(cache, sans, g, 0);
      return g;
    }
    for (var i = 0; i < sans.length; i++) {
      var item = sans[i];
      if (!item || item.result || !item.san) break;
      if (!applySan(g, item.san)) break;
      if (placementFen(gamePlacement(g)) === target) {
        commitScan(cache, sans, g, i + 1);
        return g;
      }
    }
    // aucun préfixe ne correspond (animation, ghost piece, liste SAN obsolète…) :
    // NE PAS retourner le cache si le board ne match pas — laisser le fallback syncTracked gérer.
    return null;
  }

  function commitScan(cache, sans, game, applied) {
    if (cache) { cache.sans = sans; cache.game = game; cache.applied = applied; }
  }

  function cloneGame(g) {
    try { return new root.Chess(g.fen()); } catch (e) { return null; }
  }

  // Chess -> placement {square: code}
  function gamePlacement(g) {
    var pl = {};
    var board = g.board(); // 8 rangées de 8 (rangée 8 en premier)
    for (var r = 0; r < 8; r++) {
      for (var f = 0; f < 8; f++) {
        var p = board[r][f];
        if (p) pl[FILES[f] + (8 - r)] = p.color + p.type;
      }
    }
    return pl;
  }

  // ------------------------------------------------------------------
  // Suivi par diff de placement (pas de liste de coups)
  // ------------------------------------------------------------------
  // cache : { game } — muté. Retourne Chess ou null.
  function syncTracked(pl, highlightsTo, cache) {
    var target = placementFen(pl);

    if (!cache.game) {
      if (target === START_PLACEMENT_FEN) {
        try { cache.game = new root.Chess(); return cache.game; } catch (e) { return null; }
      }
      cache.game = gameFromPlacement(pl, null, highlightsTo);
      return cache.game;
    }

    if (placementFen(gamePlacement(cache.game)) === target) return cache.game;

    var moves;
    try { moves = cache.game.moves({ verbose: true }); } catch (e) { moves = []; }
    for (var i = 0; i < moves.length; i++) {
      var m = moves[i];
      var g2 = cloneGame(cache.game);
      if (!g2) continue;
      try {
        g2.move({ from: m.from, to: m.to, promotion: m.promotion });
      } catch (e) { continue; }
      if (placementFen(gamePlacement(g2)) === target) {
        cache.game = g2;
        return g2;
      }
    }

    // position inconnue (rechargement au milieu d'une partie)
    var rebuilt = gameFromPlacement(pl, null, highlightsTo);
    if (rebuilt) cache.game = rebuilt;
    return cache.game;
  }

  // ------------------------------------------------------------------
  // Cases -> géométrie overlay (repère 800x800, 100px/case)
  // ------------------------------------------------------------------
  function squareToFileRank(sq) {
    if (!sq || sq.length < 2) return null;
    var file = FILES.indexOf(sq[0]);
    var rank = parseInt(sq[1], 10);
    if (file < 0 || !(rank >= 1 && rank <= 8)) return null;
    return { file: file, rank: rank };
  }

  // coin haut-gauche de la case dans le repère overlay
  function squareOrigin(sq, flipped) {
    var fr = squareToFileRank(sq);
    if (!fr) return null;
    var x = flipped ? (7 - fr.file) * 100 : fr.file * 100;
    // vue blanche : rangée 8 en haut (y=0), rangée 1 en bas (y=700)
    // vue noire : rangée 1 en haut, rangée 8 en bas
    var y = flipped ? (fr.rank - 1) * 100 : (8 - fr.rank) * 100;
    return { x: x, y: y };
  }

  function squareCenter(sq, flipped) {
    var o = squareOrigin(sq, flipped);
    return o ? { x: o.x + 50, y: o.y + 50 } : null;
  }

  // ------------------------------------------------------------------
  // Scores UCI -> affichage (perspective blanche)
  // ------------------------------------------------------------------
  // povIsWhite : true si le score est déjà du point de vue des blancs
  // (i.e. trait aux blancs), sinon il est du point de vue du trait.
  function formatScore(score, povIsWhite) {
    if (!score) return '';
    if (score.mate != null) {
      var n = Math.abs(score.mate);
      var whiteSign = (score.mate > 0 ? 1 : -1) * (povIsWhite ? 1 : -1);
      return (whiteSign > 0 ? 'M' : '-M') + n;
    }
    var v = score.cp / 100;
    if (!povIsWhite) v = -v;
    return (v >= 0 ? '+' : '') + v.toFixed(2);
  }

  // ------------------------------------------------------------------
  // Ligne "info ..." UCI -> objet
  // ------------------------------------------------------------------
  function parseInfoLine(line) {
    var m = line.match(/\binfo\b.*?\bdepth\s+(\d+)/);
    if (!m) return null;
    var mp = line.match(/\bmultipv\s+(\d+)/);
    var sc = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
    if (!sc) return null;
    var pvM = line.match(/\bpv\s+(.*)$/);
    var score = sc[1] === 'cp' ? { cp: parseInt(sc[2], 10) } : { mate: parseInt(sc[2], 10) };
    return {
      depth: parseInt(m[1], 10),
      multipv: mp ? parseInt(mp[1], 10) : 1,
      score: score,
      pv: pvM ? pvM[1].trim().split(/\s+/) : []
    };
  }

  // UCI "e2e4" -> SAN dans la position fen
  function uciToSan(fen, uci) {
    if (!uci || uci.length < 4) return uci || '';
    var g;
    try { g = new root.Chess(fen); } catch (e) { return uci; }
    var move = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
    if (uci.length > 4) move.promotion = uci[4];
    try {
      var mv = g.move(move);
      if (mv) return mv.san;
    } catch (e) { /* ignore */ }
    return uci;
  }

  root.CCL = {
    FILES: FILES,
    cleanSan: cleanSan, nodeSan: nodeSan, restorePieces: restorePieces,
    placementFen: placementFen,
    gameFromPlacement: gameFromPlacement,
    castleHeuristic: castleHeuristic,
    replaySan: replaySan,
    applySan: applySan,
    syncBySan: syncBySan,
    syncTracked: syncTracked,
    gamePlacement: gamePlacement,
    squareOrigin: squareOrigin,
    squareCenter: squareCenter,
    squareToFileRank: squareToFileRank,
    formatScore: formatScore,
    parseInfoLine: parseInfoLine,
    uciToSan: uciToSan,
    START_PLACEMENT_FEN: START_PLACEMENT_FEN
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
