/* popup.js — lecture/écriture des réglages + statut moteur */
(function () {
  'use strict';

  var DEFAULTS = {
    enabled: true,
    thinkMs: 800, autoDelay: 1000,
    multipv: 2,
    onlyMyTurn: true,
    showSan: true,
    showHud: true,
    trace: true
  };

  var ids = ['autoDelay', 'enabled', 'thinkMs', 'multipv', 'onlyMyTurn', 'showSan', 'showHud', 'trace'];


  const floating = location.protocol !== 'chrome-extension:';
  const host = document.createElement('div');
  host.lang = 'fr';
  if (floating) host.style.cssText = 'all:initial;position:fixed;bottom:16px;right:16px;z-index:2147483647';
  const root = host.attachShadow({mode:'closed'});
  document.body.append(host);
  function $(id) { return root.getElementById(id); }
  root.innerHTML = `
<style>
*{box-sizing:border-box}
[hidden]{display:none!important}
.wrap{color:#f3f5ef;font:14px/1.4 system-ui,sans-serif;direction:ltr;letter-spacing:normal;text-align:left;color-scheme:dark}
button,input,label{cursor:pointer}
button{color:inherit;font:inherit;border:none}
:focus-visible{outline:2px solid #bcf78c;outline-offset:3px}
#panel{width:338px;background:#171c20;overflow:auto;overscroll-behavior:contain}
.float #panel{max-width:calc(100vw - 32px);max-height:calc(100dvh - 32px);border:1px solid #424c4d;border-radius:20px;box-shadow:0 12px 50px #0007}
header,.row,.pair,footer,#launch{display:flex;align-items:center;gap:12px}
header{padding:18px;background:linear-gradient(115deg,#293b34,#1e2529 85%);border-bottom:1px solid #ffffff12}
.logo{display:grid;place-items:center;background:#b6ed87;color:#17231b;font:32px/1 Georgia,serif;width:42px;height:42px;border-radius:13px;flex:none}
.title{flex:1;min-width:0;overflow-wrap:anywhere}
strong{font-size:17px;letter-spacing:-.4px}
.status{display:block;color:#b9c3c4;font-size:12px;margin-top:3px}
.status:before{content:'';display:inline-block;width:7px;height:7px;background:currentColor;border-radius:50%;margin-right:6px}
.ready{color:#b6ed87}.loading{color:#ffd283}.error{color:#ffa698}
#close{background:#ffffff0b;border-radius:9px;font-size:21px;width:32px;height:32px;line-height:1}
#close:hover{background:#ffffff21}
#launch{background:#192122;border:1px solid #ffffff33;padding:5px 15px 5px 5px;border-radius:16px;box-shadow:0 4px 20px #0005;font-weight:650;gap:9px}
#launch:hover{border-color:#b6ed87}
#launch .logo{width:34px;height:34px;font-size:26px;border-radius:11px}
main{padding:0 19px}
.row,.pair,footer{justify-content:space-between}
.row{min-height:39px}
.master{font-weight:650;border-bottom:1px solid #ffffff15;min-height:55px}
h2{font:700 11px system-ui;letter-spacing:1.6px;text-transform:uppercase;color:#aab8bc;margin:17px 0 9px}
output{background:#b6ed8717;color:#bcf594;border-radius:7px;padding:3px 9px;font-weight:650;font-variant-numeric:tabular-nums}
input{margin:0;accent-color:#b6ed87}
input[type=range]{width:100%;margin:7px 0 11px}
input[type=checkbox]{appearance:none;background:#475055;width:36px;height:21px;border-radius:20px;padding:3px;flex:none}
input[type=checkbox]:before{content:'';display:block;width:15px;height:15px;background:#edf2f2;border-radius:50%}
input:checked{background:#b6ed87}
input:checked:before{transform:translateX(15px);background:#19251c}
footer{padding:13px 19px;border-top:1px solid #ffffff12;margin-top:13px;font-size:11px;color:#a8b5ba}
@media(prefers-reduced-motion:no-preference){input:before{transition:transform .16s}#panel{animation:appear .16s ease-out}@keyframes appear{from{opacity:0;transform:translateY(5px)}}}
</style>
<div class="wrap">
<button id="launch" aria-expanded="false" aria-controls="panel" hidden><span class="logo" aria-hidden="true">♞</span>Chess Advisor</button>
<div id="autoNotice" hidden role="status" style="position:absolute;bottom:calc(100% + 6px);right:0;background:#192126;color:#bcf594;padding:8px 12px;border-radius:12px;width:max-content;max-width:260px;pointer-events:none"></div>
<section id="panel" aria-label="Chess Advisor">
<header><span class="logo" aria-hidden="true">♞</span><div class="title"><strong>Chess Advisor</strong><span id="status" role="status" class="status">…</span></div><button id="close" aria-label="Fermer" hidden>×</button></header>
<main>
<label class="row master">Activer l’analyse<input type="checkbox" id="enabled"></label>
<h2>Analyse</h2>
<label class="pair" for="thinkMs">Temps de réflexion<output id="thinkMsVal"></output></label>
<input type="range" id="thinkMs" min="200" max="3000" step="100">
<label class="pair" for="multipv">Coups suggérés<output id="multipvVal"></output></label>
<input type="range" id="multipv" min="1" max="3" step="1">
<label class="row">Seulement à mon tour<input type="checkbox" id="onlyMyTurn"></label>
<h2>Jeu automatique</h2>
<label id="autoRow" class="row" hidden>Autoplay · touche P<input id="autoPlay" type="checkbox"></label>
<div id="autoHint" style="font-size:12px;color:#ffd283;margin-bottom:8px">Activation depuis le menu de la partie. Contre un humain, l’aide du moteur est interdite sur Chess.com et peut entraîner la fermeture du compte.</div>
<label class="pair" for="autoDelay">Délai après calcul<output id="autoDelayVal"></output></label>
<input type="range" id="autoDelay" min="0" max="10000" step="100">
<details id="diag" hidden style="margin:6px 0 12px">
<summary style="cursor:pointer;color:#bcf594">Diagnostics · v3</summary>
<textarea readonly id="logs" aria-label="Journal local" rows="6" style="width:100%;margin:8px 0;background:#111719;color:#e5efee;font:12px/1.4 monospace;resize:vertical"></textarea>
<button id="copyLogs" style="background:#35463d;border-radius:8px;padding:7px 12px">Copier les logs</button>
</details>
<h2>Échiquier</h2>
<label class="row">Notation des coups (SAN)<input type="checkbox" id="showSan"></label>
<label class="row">Score et ligne principale<input type="checkbox" id="showHud"></label>
<label class="row">Flèches animées<input type="checkbox" id="trace"></label>
</main><footer><span>Stockfish 16 NNUE</span><span>Calcul local</span></footer>
</section></div>`;
  if (floating) {
    $('autoRow').hidden = false;
    $('diag').hidden = false;
    const journal = () => window.CCCheat.diagnostics.join('\n');
    function refreshLogs() {
      if (!$('diag').open || root.activeElement === $('logs')) return;
      $('logs').value = journal();
      $('logs').scrollTop = $('logs').scrollHeight;
    }
    $('diag').ontoggle = refreshLogs;
    window.addEventListener('cc-diagnostic', refreshLogs);
    $('copyLogs').onclick = async () => {
      const text = journal();
      try {
        await navigator.clipboard.writeText(text);
        $('copyLogs').textContent = 'Copié !';
      } catch {
        $('logs').value = text;
        $('logs').focus();
        $('logs').select();
        $('copyLogs').textContent = 'Appuie sur Ctrl+C';
      }
      setTimeout(() => { $('copyLogs').textContent = 'Copier les logs'; }, 2500);
    };
    $('autoPlay').onchange = () => {
      $('autoPlay').checked = window.CCCheat.setAuto($('autoPlay').checked);
    };
    let noticeTimer;
    window.addEventListener('cc-auto-state', e => {
      $('autoPlay').checked = e.detail.active;
      $('launch').lastChild.textContent = e.detail.active ? 'Auto · P' : 'Chess Advisor';
      $('autoNotice').textContent = e.detail.text;
      $('autoNotice').hidden = false;
      clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => { $('autoNotice').hidden = true; }, 3000);
    });
    window.addEventListener('keydown', e => {
      if (e.key?.toLowerCase() !== 'p' || e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      const target = e.target === host ? root.activeElement : e.target;
      if (target?.isContentEditable || target?.closest?.('textarea,select,[role="textbox"],input:not([type="checkbox"]):not([type="range"])')) return;
      e.preventDefault();
      e.stopPropagation();
      window.CCCheat.setAuto(!$('autoPlay').checked);
    }, true);
    root.querySelector('.wrap').classList.add('float');
    $('close').hidden = $('launch').hidden = false;
    $('panel').hidden = true;
    function toggle(open) {
      $('panel').hidden = !open;
      $('launch').hidden = open;
      $('launch').setAttribute('aria-expanded', String(open));
      $(open ? 'close' : 'launch').focus();
    }
    $('launch').onclick = () => toggle(true);
    $('close').onclick = () => toggle(false);
    root.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape') toggle(false);
    });
  }


  function apply(s) {
    $('autoPlay').disabled = !s.enabled;
    $('autoDelay').value = s.autoDelay;
    $('autoDelayVal').textContent = s.autoDelay + ' ms';
    $('enabled').checked = !!s.enabled;
    $('thinkMs').value = s.thinkMs;
    $('thinkMsVal').textContent = s.thinkMs + ' ms';
    $('multipv').value = s.multipv;
    $('multipvVal').textContent = s.multipv;
    $('onlyMyTurn').checked = !!s.onlyMyTurn;
    $('showSan').checked = !!s.showSan;
    $('showHud').checked = !!s.showHud;
    $('trace').checked = !!s.trace;
  }

  function read(s) {
    s.autoDelay = Number($('autoDelay').value);
    s.enabled = $('enabled').checked;
    s.thinkMs = parseInt($('thinkMs').value, 10);
    s.multipv = parseInt($('multipv').value, 10);
    s.onlyMyTurn = $('onlyMyTurn').checked;
    s.showSan = $('showSan').checked;
    s.showHud = $('showHud').checked;
    s.trace = $('trace').checked;
    return s;
  }

  var current = Object.assign({}, DEFAULTS);

  function save() {
    read(current);
    chrome.storage.local.set({ ccSettings: current });
    apply(current);
  }

  function renderStatus(st, detail) {
    var el = $('status');
    var map = {
      ready: ['ready', 'Moteur prêt'],
      loading: ['loading', 'Moteur en cours de chargement…'],
      error: ['error', 'Erreur moteur (recharge la page)']
    };
    var m = map[st] || [ '', 'En attente d\'une partie' ];
    el.className = 'status ' + m[0];
    el.textContent = m[1] + (st === 'error' && detail ? ' — ' + detail : '');
  }

  (function init() {
    chrome.storage.local.get(['ccSettings', 'ccStatus'], function (r) {
      current = Object.assign({}, DEFAULTS, r.ccSettings || {});
      apply(current);
      renderStatus(r.ccStatus && r.ccStatus.engine, r.ccStatus && r.ccStatus.detail);
    });

    ids.forEach(function (id) {
      if ($(id).type === 'range') $(id).addEventListener('input', () => {
        $(id + 'Val').textContent = $(id).value + (id !== 'multipv' ? ' ms' : '');
      });
      $(id).addEventListener('change', save);
    });

    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local') return;
      if (changes.ccStatus) {
        var s = changes.ccStatus.newValue;
        renderStatus(s && s.engine, s && s.detail);
      }
      if (changes.ccSettings) {
        current = Object.assign({}, DEFAULTS, changes.ccSettings.newValue || {});
        apply(current);
      }
    });
  })();
})();
