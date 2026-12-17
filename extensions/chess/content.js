/*
 * content.js — orchestrateur chess.com.
 *
 *  1. lit l'échiquier (wc-chess-board, classes square-XY absolues)
 *  2. suit la partie : liste de coups .node (replay SAN, gère la
 *     navigation dans l'historique) ou diff de placement en secours
 *  3. lance Stockfish (worker WASM) sur la position du trait
 *  4. dessine flèche + ping via CCOverlay
 *
 * Ordre des content_scripts : engine/chess.global.js, lib/logic.js,
 * overlay.js, content.js (même monde isolé, variables partagées).
 */
(function () {
  'use strict';

  // ------------------------------------------------------------------
  // Réglages
  // ------------------------------------------------------------------
  var DEFAULTS = {
    enabled: true,
    thinkMs: 800, autoDelay: 1000,
    multipv: 2,
    onlyMyTurn: true,
    showSan: true,
    showHud: true,
    trace: true
  };
  var settings = Object.assign({}, DEFAULTS);

  function loadSettings() {
    try {
      chrome.storage.local.get(['ccSettings'], function (r) {
        if (r && r.ccSettings) {
          settings = Object.assign({}, DEFAULTS, r.ccSettings);
          if (settings.enabled) ensureEngine();
        }
        renderTick(true);
      });
    } catch (e) { /* pas d'environnement chrome (tests) */ }
  }

  try {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local' || !changes.ccSettings) return;
      var previous = settings;
      settings = Object.assign({}, DEFAULTS, changes.ccSettings.newValue || {});
      if (autoUrl) autoLog('Réglages modifiés', {oldDelayMs:previous.autoDelay, oldThinkMs:previous.thinkMs});
      if (!settings.enabled) setAuto(false);
      if (previous.thinkMs !== settings.thinkMs || previous.multipv !== settings.multipv) {
        bestAuto = null;
        lastFen = lastResults = null;
      }
      if (settings.enabled) ensureEngine();
      lastRenderSig = ''; // forcer redraw
      renderTick(true);
    });
  } catch (e) { /* ignore */ }

  // ------------------------------------------------------------------
  // État
  // ------------------------------------------------------------------
  var sanCache = {};       // cache replay liste de coups (syncBySan)
  var trackedCache = {};   // cache suivi par placement (syncTracked)
  var lastFen = null;
  var lastResults = null;  // résultats UCI publiés
  var lastResultsFen = null;
  var lastBoard = null;    // élément board courant
  var lastRenderSig = '';
  var statusSent = null;
  var idSeq = 0;

  function setStatus(engine, detail) {
    if (statusSent === engine && !detail) return;
    statusSent = engine;
    try {
      chrome.storage.local.set({
        ccStatus: { engine: engine, at: Date.now(), detail: detail || null }
      });
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------
  // Lecture du DOM : board
  // ------------------------------------------------------------------
  function findBoard() {
    var cands = document.querySelectorAll('wc-chess-board, chess-board');
    var best = null, bestArea = 0, i, b, r;
    for (i = 0; i < cands.length; i++) {
      b = cands[i];
      r = b.getBoundingClientRect();
      if (r.width > 100 && r.height > 100 && r.width * r.height > bestArea) {
        bestArea = r.width * r.height;
        best = b;
      }
    }
    if (best) return { el: best, kind: 'class' };

    var cgs = document.querySelectorAll('cg-board');
    best = null; bestArea = 0;
    for (i = 0; i < cgs.length; i++) {
      b = cgs[i];
      r = b.getBoundingClientRect();
      if (r.width > 100 && r.height > 100 && r.width * r.height > bestArea) {
        bestArea = r.width * r.height;
        best = b;
      }
    }
    if (best) return { el: best, kind: 'cg' };
    return null;
  }

  function isFlipped(board) {
    if (board.kind === 'class') return board.el.classList.contains('flipped');
    // variante chessground : étiquette de coordonnées « 1 » en haut = vu des noirs
    var svg = board.el.parentElement
      ? board.el.parentElement.querySelector('svg [class*=coordinate], svg text')
      : null;
    if (svg) {
      var t = (svg.textContent || '').trim();
      if (t === '1') return true;
      if (t === '8') return false;
    }
    return false;
  }

  function sqFromCls(cls) {
    // "square-51" -> "e1" (file d'abord, coordonnées absolues)
    // \d{2} ne fonctionne pas sur chess.com -> utilise [0-9]
    var m = /^square-([0-9])([0-9])$/.exec(cls);
    if (!m) return null;
    var file = parseInt(m[1], 10), rank = parseInt(m[2], 10);
    if (!(file >= 1 && file <= 8 && rank >= 1 && rank <= 8)) return null;
    return 'abcdefgh'[file - 1] + rank;
  }

  var PIECE_CODE = /^[wb][prnbqk]$/;
  var WORD_PIECE = { p: 'p', n: 'n', b: 'b', r: 'r', q: 'q', k: 'k' };

  function readPlacement(board) {
    var pl = {};
    var i, els;
    if (board.kind === 'class') {
      els = board.el.querySelectorAll('.piece');
      for (i = 0; i < els.length; i++) {
        var el = els[i];
        var cls = el.classList;
        if (cls.contains('ghost') || cls.contains('drag')) continue;
        var pc = null, sq = null, j;
        for (j = 0; j < cls.length; j++) {
          if (!pc && PIECE_CODE.test(cls[j])) pc = cls[j];
          if (!sq && /^square-[0-9]{2}$/.test(cls[j])) sq = cls[j];
        }
        if (!pc || !sq) continue;
        var name = sqFromCls(sq);
        if (name) pl[name] = pc;
      }
      return pl;
    }

    // variante chessground : position via transform translate(px)
    var rect = board.el.getBoundingClientRect();
    var size = rect.width / 8;
    if (!(size > 10)) return pl;
    var flipped = isFlipped(board);
    els = board.el.querySelectorAll('piece, .piece');
    for (i = 0; i < els.length; i++) {
      var p = els[i];
      var c = p.classList;
      if (c.contains('ghost') || c.contains('dragging')) continue;
      var tm = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/.exec(
        (p.style && p.style.transform) || '');
      if (!tm) continue;
      var col = Math.round(parseFloat(tm[1]) / size);
      var row = Math.round(parseFloat(tm[2]) / size);
      if (col < 0 || col > 7 || row < 0 || row > 7) continue;
      var file = flipped ? 7 - col : col;
      var rank = flipped ? row + 1 : 8 - row;
      var code = pieceCodeFromClasses(c);
      if (code) pl['abcdefgh'[file] + rank] = code;
    }
    return pl;
  }

  function pieceCodeFromClasses(cls) {
    var j, color = null, type = null;
    for (j = 0; j < cls.length; j++) {
      var c = cls[j];
      if (PIECE_CODE.test(c)) return c;
      if (c === 'white') color = 'w';
      if (c === 'black') color = 'b';
      if (WORD_PIECE[c]) type = WORD_PIECE[c];
      if (/^w[prnbqk]$/.test(c)) { color = 'w'; type = c[1]; }
      if (/^b[prnbqk]$/.test(c)) { color = 'b'; type = c[1]; }
    }
    return color && type ? color + type : null;
  }

  // ------------------------------------------------------------------
  // Lecture du DOM : liste de coups, highlights
  // ------------------------------------------------------------------
  function readSanList() {
    var nodes = document.querySelectorAll('.node');
    if (!nodes.length) return null;

    // regroupe par conteneur de liste, garde la plus grosse liste visible
    var groups = new Map();
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var r = n.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      var host = n.closest('wc-simple-move-list, .move-list, .moves') || n.parentElement;
      if (!groups.has(host)) groups.set(host, []);
      groups.get(host).push(n);
    }
    var best = null;
    groups.forEach(function (g) {
      if (!best || g.length > best.length) best = g;
    });
    if (!best || !best.length) return null;

    // ne garde que la ligne principale si elle est identifiable
    var main = best.filter(function (n) { return n.classList.contains('main-line-ply'); });
    var use = main.length ? main : best;

    return use.map(CCL.nodeSan);
  }

  function readHighlightTo(board) {
    var els = board.el.querySelectorAll('[class*=highlight]');
    var found = [];
    for (var i = 0; i < els.length; i++) {
      var cls = els[i].classList;
      for (var j = 0; j < cls.length; j++) {
        var sq = sqFromCls(cls[j]);
        if (sq) { found.push(sq); break; }
      }
    }
    // le dernier surlignage = dernier coup joué : dernière case = destination
    return found.length ? found[found.length - 1] : null;
  }

  // ------------------------------------------------------------------
  // Suivi de partie
  // ------------------------------------------------------------------
  var pieceHistory = {raw:[], fixed:[]};
  function syncState(board, pl) {
    if (pieceHistory.board !== board.el || pieceHistory.url !== location.href)
      pieceHistory = {raw:[], fixed:[], board:board.el, url:location.href};
    var sans = readSanList();
    if (sans && sans.length) sans = CCL.restorePieces(sans, pl, pieceHistory);
    else pieceHistory = {raw:[], fixed:[], board:board.el, url:location.href};
    var game = null;
    var sawResult = false;

    if (sans) {
      for (var i = 0; i < sans.length; i++) {
        if (sans[i] && sans[i].result) { sawResult = true; break; }
      }
      game = CCL.syncBySan(sans, pl, sanCache);
    }
    if (!game) {
      game = CCL.syncTracked(pl, readHighlightTo(board), trackedCache);
    }
    return { game: game, sawResult: sawResult, sans: sans };
  }

  var GAME_OVER_SEL = '[class*=game-over], [class*=gameOver], ' +
    '.live-game-buttons-game-over, [class*=gameOverControls], [class*=game-over-controls]';

  function domGameOver() {
    var els = document.querySelectorAll(GAME_OVER_SEL);
    for (var i = 0; i < els.length; i++) {
      var r = els[i].getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return true;
    }
    return false;
  }

  function gameIsOver(state) {
    if (state.sawResult) return true;
    try { if (state.game && state.game.game_over()) return true; } catch (e) { /* ignore */ }
    return domGameOver();
  }

  // ------------------------------------------------------------------
  // Moteur (Stockfish WASM en worker)
  // ------------------------------------------------------------------
  var worker = null;
  var engineReady = false;
  var engineFailed = false;
  var engineFailAt = 0;
  var engineStarting = false;
  var inFlight = null;   // {fen, results:Map, lastPublish}
  var pendingFen = null;
  var pendingSettings = null;

  function ensureEngine() {
    if (worker || engineStarting) return;
    if (engineFailed && Date.now() - engineFailAt < 15000) return; // retry après 15s
    engineFailed = false;

    // MV3 : un Worker ne peut JAMAIS pointer vers chrome-extension:// depuis
    // une page web (même avec web_accessible_resources — cf. Chromium #40186218).
    // On charge donc le code + le wasm + le réseau NNUE en blobs (même origine
    // que la page) puis on fabrique un worker "blob:".
    engineStarting = true;
    buildEngineCode().then(function (code) {
      engineStarting = false;
      if (worker) return;
      try {
        var blob = new Blob([code], { type: 'text/javascript' });
        worker = new Worker(URL.createObjectURL(blob));
        setStatus('loading');
        worker.onmessage = onEngineMessage;
        worker.onerror = function (e) {
          var msg = (e && e.message) || 'worker error';
          console.warn('[CC] engine error', msg, e && e.filename, e && e.lineno);
          try {
            document.documentElement.setAttribute('data-cc-error',
              msg + ' @' + (e && e.lineno));
          } catch (err) { /* ignore */ }
          try { worker.terminate(); } catch (err) { /* ignore */ }
          worker = null;
          engineReady = false;
          inFlight = lastFen = pendingFen = pendingSettings = null;
          engineFailed = true;
          engineFailAt = Date.now();
          setStatus('error', msg);
        };
        worker.postMessage('uci');
      } catch (err) {
        if (worker) worker.terminate();
        worker = null;
        engineFailed = true;
        engineFailAt = Date.now();
        setStatus('error', (err && err.message) || String(err));
      }
    }).catch(function (err) {
      engineStarting = false;
      var msg = (err && err.message) || String(err);
      try { document.documentElement.setAttribute('data-cc-error', msg); } catch (e) { /* ignore */ }
      engineFailed = true;
      engineFailAt = Date.now();
      setStatus('error', msg);
    });
  }

  // Prépare le code du worker : JS patché (locateFile -> blobs) + wasm + nnue.
  var engineCodePromise = null;
  function buildEngineCode() {
    if (engineCodePromise) return engineCodePromise;
    var base = chrome.runtime.getURL('engine/');
    function asset(name) {
      return fetch(base + name).then(function (r) {
        if (!r.ok) throw new Error(name + ' (HTTP ' + r.status + ')');
        return r;
      });
    }
    engineCodePromise = Promise.all([
      asset('stockfish-nnue-16-single.js').then(function (r) { return r.text(); }),
      asset('stockfish-nnue-16-single.wasm').then(function (r) { return r.arrayBuffer(); }),
      asset('nn-5af11540bbfe.nnue').then(function (r) { return r.arrayBuffer(); })
    ]).then(function (p) {
      var wasmUrl = URL.createObjectURL(new Blob([p[1]], { type: 'application/wasm' }));
      var nnueUrl = URL.createObjectURL(new Blob([p[2]], { type: 'application/octet-stream' }));
      var code = p[0];
      var oldLoc = 'locateFile:function(e){return e}';
      if (code.indexOf(oldLoc) < 0) throw new Error('locateFile introuvable dans le moteur');
      code = code.replace(oldLoc,
        'locateFile:function(e){return-1<e.indexOf(".wasm")?' +
        JSON.stringify(wasmUrl) + ':' + JSON.stringify(nnueUrl) + '}');
      // Le .nnue est ouvert par un XHR avec son nom BRUT (sans passer par
      // locateFile) : dans un worker "blob:" aucune base n'existe -> "Invalid URL".
      // On résout toute URL relative vers le blob du réseau NNUE.
      code = 'var __ccOpen=XMLHttpRequest.prototype.open;' +
        'XMLHttpRequest.prototype.open=function(){var a=[].slice.call(arguments);' +
        'if(!/^[a-z][a-z0-9+.-]*:/i.test(String(a[1])))a[1]=' + JSON.stringify(nnueUrl) + ';' +
        'return __ccOpen.apply(this,a)};' + code;
      return code;
    }).catch(function (e) {
      engineCodePromise = null; // permettre un retry propre
      throw e;
    });
    return engineCodePromise;
  }

  function onEngineMessage(ev) {
    var line = ev.data;
    if (typeof line !== 'string') return;

    if (line === 'uciok') {
      engineReady = true;
      setStatus('ready');
      // USE NNUE obligatoire : sans ça Stockfish tourne en évaluation
      // classique (beaucoup plus faible). Le fichier est chargé de façon
      // asynchrone par XHR relatif à l'URL du worker (engine/*.nnue) ; les
      // commandes UCI étant séquentielles, le premier `go` ne partira
      // qu'après la fin du chargement.
      try {
        worker.postMessage('setoption name Use NNUE value true');
        worker.postMessage('setoption name Hash value 32');
      } catch (e) { /* ignore */ }
      if (pendingFen) {
        var f = pendingFen, s = pendingSettings;
        pendingFen = null; pendingSettings = null;
        startAnalysis(f, s);
      }
      return;
    }

    if (line.indexOf('bestmove') === 0) {
      var job = inFlight;
      inFlight = null;
      if (autoUrl) autoLog('Réponse moteur', {move:line.split(' ')[1], current:!!job && job.fen === lastFen});
      if (job && !pendingFen && job.fen === lastFen) {
        bestAuto = { fen: job.fen, move: line.split(/\s+/)[1], at: Date.now() };
        publish(job, true);
      }
      if (pendingFen) {
        var f2 = pendingFen, s2 = pendingSettings;
        pendingFen = null; pendingSettings = null;
        startAnalysis(f2, s2);
      }
      return;
    }

    if (line.indexOf('info ') === 0 && inFlight) {
      var info = CCL.parseInfoLine(line);
      if (info && info.pv.length) {
        inFlight.results.set(info.multipv, info);
        if (info.depth > inFlight.depth) inFlight.depth = info.depth;
        var now = Date.now();
        if (now - inFlight.lastPublish > 150) {
          inFlight.lastPublish = now;
          publish(inFlight, false);
        }
      }
    }
  }

  function startAnalysis(fen, opts) {
    if (!worker || !engineReady) {
      pendingFen = fen;
      pendingSettings = opts;
      ensureEngine();
      return;
    }
    if (inFlight) {
      pendingFen = fen;
      pendingSettings = opts;
      try { worker.postMessage('stop'); } catch (e) { /* ignore */ }
      return;
    }
    inFlight = { fen: fen, results: new Map(), depth: 0, lastPublish: 0, opts: opts };
    try {
      worker.postMessage('setoption name MultiPV value ' + opts.multipv);
      worker.postMessage('position fen ' + fen);
      worker.postMessage('go movetime ' + opts.thinkMs);
    } catch (e) {
      inFlight = null;
    }
  }

  function analyze(fen) {
    startAnalysis(fen, {
      multipv: Math.max(1, Math.min(3, settings.multipv | 0 || 1)),
      thinkMs: Math.max(100, Math.min(5000, settings.thinkMs | 0 || 800))
    });
  }

  // ------------------------------------------------------------------
  // Publication des résultats -> overlay
  // ------------------------------------------------------------------
  function pvSans(fen, pv) {
    var out = [];
    try {
      var g = new Chess(fen);
      for (var i = 0; i < pv.length && i < 8; i++) {
        var u = pv[i];
        if (!u || u.length < 4) break;
        var mv = g.move({
          from: u.slice(0, 2), to: u.slice(2, 4),
          promotion: u.length > 4 ? u[4] : undefined
        });
        if (!mv) break;
        out.push(mv.san);
      }
    } catch (e) { /* ignore */ }
    return out;
  }

  function publish(job, final) {
    // la position a changé ou le conseil a été masqué entre-temps
    if (job.fen !== lastFen) return;
    var turn = 'w';
    try { turn = new Chess(job.fen).turn(); } catch (e) { /* ignore */ }
    var povIsWhite = turn === 'w';

    var list = [];
    job.results.forEach(function (info) { list.push(info); });
    list.sort(function (a, b) { return a.multipv - b.multipv; });
    list = list.slice(0, job.opts.multipv);
    if (!list.length) return;

    var results = list.map(function (info) {
      var uci = info.pv[0];
      return {
        san: CCL.uciToSan(job.fen, uci),
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        scoreText: CCL.formatScore(info.score, povIsWhite),
        pvSan: pvSans(job.fen, info.pv),
        depth: info.depth,
        score: info.score
      };
    });

    lastResults = results;
    lastResultsFen = job.fen;
    renderTick(true);
    if (final) { /* bestmove : rien de plus */ }
  }

  // ------------------------------------------------------------------
  // Boucle principale
  // ------------------------------------------------------------------
  var autoUrl = '', autoBoard = null, bestAuto = null, playedFen = null, autoSide = null;
  var autoGeneration = 0, attempt = null, stableKey = '', stableAt = 0;
  var lastWait = '', waitSince = 0, lastReport = 0;
  var diagnostics = [];
  function autoLog(event, data) {
    var line = '[ChessMenu] ' + new Date().toISOString().slice(11,23) + ' ' + event + ' ' +
      JSON.stringify(Object.assign({delayMs:settings.autoDelay, thinkMs:settings.thinkMs,
        engineReady:engineReady, calculating:!!inFlight, queued:!!pendingFen}, data));
    diagnostics.push(line);
    if (diagnostics.length > 60) diagnostics.shift();
    console.info(line);
    window.dispatchEvent(new Event('cc-diagnostic'));
  }
  function waiting(reason, data) {
    if (!autoUrl) return;
    var now = Date.now();
    if (reason !== lastWait) { lastWait = reason; waitSince = now; }
    else if (now - lastReport < 5000) return;
    lastReport = now;
    autoLog('Attente : ' + reason, Object.assign({elapsedMs:now-waitSince}, data));
  }
  function resetAttempt() {
    autoGeneration++;
    attempt = null;
    playedFen = null;
    stableKey = '';
  }
  function setAuto(on, message) {
    resetAttempt();
    autoUrl = on && settings.enabled ? location.href : '';
    lastWait = '';
    autoLog(autoUrl ? 'ON' : 'OFF', {reason:message || (settings.enabled ? 'commande' : 'analyse désactivée')});
    autoBoard = null;
    autoSide = null;
    window.dispatchEvent(new CustomEvent('cc-auto-state', {detail:{
      active:!!autoUrl, text:message || (autoUrl ? 'Autoplay actif' : settings.enabled ? 'Autoplay arrêté' : 'Active d’abord l’analyse')
    }}));
    return !!autoUrl;
  }

  function playIfReady(board, state, fen, flipped) {
    if (!autoUrl) return;
    var key = fen.split(' ').slice(0, 2).join(' ');
    if (key !== stableKey) {
      autoLog('Position', {fen:fen, side:flipped?'b':'w', history:state.sans?.length});
      stableKey = key;
      stableAt = Date.now();
    }
    if (location.href !== autoUrl || gameIsOver(state) ||
        (autoBoard && (autoBoard !== board.el || autoSide !== flipped))) {
      setAuto(false, location.href !== autoUrl ? 'Navigation' : gameIsOver(state) ? 'Partie terminée' :
        autoBoard !== board.el ? 'Échiquier remplacé' : 'Orientation modifiée');
      return;
    }
    autoBoard = board.el;
    autoSide = flipped;
    if (attempt) {
      if (attempt.busy) return waiting('confirmation');
      if (attempt.key !== key) {
        if (Date.now() - stableAt < 180) return waiting('transition');
        attempt = null;
        playedFen = null;
      } else if (Date.now() < attempt.retryAt) return waiting('nouvel essai');
    }
    if (Date.now() - stableAt < 180) return waiting('stabilisation');
    if (document.hidden || !document.hasFocus()) return waiting('focus');
    if (state.game.turn() !== (flipped ? 'b' : 'w')) return waiting('tour adverse');
    if (!bestAuto || bestAuto.fen !== fen) return waiting('résultat moteur', {fen:fen, previous:bestAuto?.fen});
    if (playedFen === fen) return waiting('coup déjà envoyé');
    if (inFlight) return waiting('calcul en cours');
    if (Date.now() - bestAuto.at < settings.autoDelay) return waiting('délai');
    var move = bestAuto.move;
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move)) return waiting('coup invalide',{move:move});
    if (state.sans && state.sans.length) {
      var end = CCL.replaySan(state.sans);
      if (!end || end.fen().split(' ').slice(0,2).join(' ') !== key) return waiting('historique divergent',{board:key,history:end?.fen()});
    }
    function point(square) {
      var rect = board.el.getBoundingClientRect();
      var center = CCL.squareCenter(square, flipped);
      var x = rect.left + center.x * rect.width / 800;
      var y = rect.top + center.y * rect.height / 800;
      var target = document.elementFromPoint(x, y);
      if (!target || !board.el.contains(target)) return null;
      return {target:target, x:x, y:y};
    }
    var start = point(move.slice(0,2)), endPoint = point(move.slice(2,4));
    if (!start || !endPoint) return waiting('case masquée',{from:!!start,to:!!endPoint});
    playedFen = fen;
    var current = attempt = { key:key, busy:true, count:attempt ? attempt.count + 1 : 1 };
    var generation = ++autoGeneration;
    function finish(confirmed) {
      autoLog('Vérification', {changed:confirmed, move:move, attempt:current.count});
      current.busy = false;
      if (confirmed) {
        attempt = null;
        return;
      }
      playedFen = null;
      if (current.count >= 2) return setAuto(false, 'Coup non confirmé après 2 essais · P pour reprendre');
      current.retryAt = Date.now() + 400;
    }
    function clickSquare(pt) {
      ['pointerdown','mousedown','pointerup','mouseup','click'].forEach(function (type) {
        var EventClass = type.startsWith('pointer') ? PointerEvent : MouseEvent;
        pt.target.dispatchEvent(new EventClass(type, { bubbles:true, composed:true, cancelable:true, detail:1,
          view:window, clientX:pt.x, clientY:pt.y, buttons:type.endsWith('down') ? 1 : 0,
          pointerId:1, pointerType:'mouse', isPrimary:true }));
      });
    }
    function unchanged() {
      return board.el.isConnected && location.href === autoUrl && isFlipped(board) === flipped &&
        CCL.placementFen(readPlacement(board)) === fen.split(' ')[0];
    }
    autoLog('Clic départ',{move:move, attempt:current.count, elapsedMs:Date.now()-bestAuto.at});
    clickSquare(start);
    setTimeout(function () {
      if (generation !== autoGeneration) return;
      var dest = point(move.slice(2,4));
      if (!dest || !unchanged() || document.hidden || !document.hasFocus() || domGameOver()) {
        autoLog('Clic interrompu',{destination:!!dest, same:unchanged(), hidden:document.hidden, focus:document.hasFocus(), over:domGameOver()});
        finish(false);
        return;
      }
      autoLog('Clic arrivée',{move:move});
      clickSquare(dest);
      if (move.length === 5) return setAuto(false, 'Promotion à vérifier');
      var sentAt = Date.now();
      function confirm() {
        if (generation !== autoGeneration) return;
        if (!unchanged() && stableKey !== key && Date.now() - stableAt >= 180) return finish(true);
        if (Date.now() - sentAt >= 1800) return finish(!unchanged());
        setTimeout(confirm, 100);
      }
      setTimeout(confirm, 100);
    }, 120);
  }

  function renderTick(force) {
    if (document.hidden) return waiting('onglet masqué');
    if (!settings.enabled) {
      if (lastBoard) { CCOverlay.clear(lastBoard); lastBoard = null; }
      lastFen = null;
      return;
    }

    var board = findBoard();
    if (!board) {
      waiting('échiquier absent');
      if (lastBoard) { CCOverlay.clear(lastBoard); lastBoard = null; }
      lastFen = null;
      lastResults = null;
      lastRenderSig = '';
      return;
    }
    if (!board.el._ccId) board.el._ccId = 'b' + (++idSeq);
    lastBoard = board;

    var pl = readPlacement(board);
    if (!pl || Object.keys(pl).length === 0) { stableKey = ""; return waiting("plateau vide"); }

    var state = syncState(board, pl);
    if (!state.game) { stableKey = ""; return waiting("synchronisation"); }

    // Validation croisée : le jeu retourné doit correspondre au placement lu
    // Si mismatch -> le cache syncBySan est obsolète (liste de coups pas à jour)
    // On invalide le cache et on force un resync au tick suivant
    var gamePlacementFen = CCL.placementFen(CCL.gamePlacement(state.game));
    var boardPlacementFen = CCL.placementFen(pl);
    if (gamePlacementFen !== boardPlacementFen) {
      stableKey = "";
      waiting('placement divergent',{board:boardPlacementFen,game:gamePlacementFen});
      sanCache = {}; // force resync complet au prochain tick
      trackedCache = {};
      return; // attend le prochain tick (250ms)
    }

    var fen = state.game.fen();
    var over = gameIsOver(state);
    var flipped = isFlipped(board);
    var myColor = flipped ? 'b' : 'w';
    var turn = state.game.turn();
    var myTurn = turn === myColor;
    if (fen !== lastFen) bestAuto = null;
    playIfReady(board, state, fen, flipped);

    // Si partie finie MAIS le board n'est pas à la position finale
    // (mode revue d'historique), on continue d'analyser la position courante
    if (over && state.sawResult) {
      var finalGame = CCL.replaySan(state.sans);
      if (finalGame && finalGame.fen() !== fen) over = false;
    }

    if (over || (settings.onlyMyTurn && !myTurn)) {
      CCOverlay.clear(board.el);
      lastFen = null;
      lastResults = null;
      pendingFen = pendingSettings = null;
      if (inFlight) {
        try { worker && worker.postMessage('stop'); } catch (e) { /* ignore */ }
      }
      return;
    }

    if (!worker) ensureEngine(); // relance après échec (les guards internes
    // gèrent le délai de retry de 15 s et l'état déjà-prêt)
    if (fen !== lastFen) {
      lastFen = fen;
      if (lastResultsFen !== fen) lastResults = null;
      analyze(fen);
    }

    // dessin : (ré)affiche si le contexte a changé
    var seq = lastResults ? lastResultsFen + '|' + lastResults.length + '|' +
      lastResults[0].depth : '';
    var want = [board.el._ccId, flipped, seq, settings.showSan,
      settings.showHud, settings.trace, settings.onlyMyTurn].join('|');
    if (force || want !== lastRenderSig) {
      lastRenderSig = want;
      if (lastResults && lastResultsFen === fen) {
        CCOverlay.render(board.el, lastResults, flipped, {
          showSan: settings.showSan,
          trace: settings.trace
        });
        if (settings.showHud) {
          CCOverlay.hud(board.el, {
            evalText: lastResults[0].scoreText,
            depth: lastResults[0].depth,
            line: lastResults[0].pvSan.slice(0, 8).join(' ')
          });
        } else {
          CCOverlay.hud(board.el, null);
        }
      } else if (!lastResults) {
        CCOverlay.clear(board.el);
      }
    }
  }

  // ------------------------------------------------------------------
  // Démarrage
  // ------------------------------------------------------------------
  autoLog('Extension chargée · diagnostic v3');
  loadSettings();

  setInterval(function () {
    try { renderTick(false); } catch (e) { autoLog('Erreur de lecture', {message:String(e)}); }
  }, 250);

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) renderTick(true);
  });

  // debug console (ouvert en devtools sur chess.com)
  window.CCCheat = {
    setAuto: setAuto,
    get diagnostics() { return diagnostics.slice(); },
    get settings() { return settings; },
    get fen() { return lastFen; },
    get results() { return lastResults; },
    tick: function () { renderTick(true); }
  };
})();
