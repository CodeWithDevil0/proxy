// aproxy — globe en points animé, fond de la page d'accueil.
// Canvas 2D, sans dépendance. Terres dessinées en points rouges, liaisons en
// pointillés « Vous → aproxy → sites ». L'animation s'arrête dès que le globe
// n'est plus visible (onglet caché, navigation dans le proxy, défilement) et
// reste figée si le système demande moins d'animations.
(function () {
  "use strict";

  var canvas = document.getElementById("globe");
  if (!canvas || !canvas.getContext) return;
  var ctx = canvas.getContext("2d");
  if (!ctx) return;

  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var DEG = Math.PI / 180;
  var MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  var TILT = 0.38; // inclinaison : l'hémisphère nord penche vers l'écran
  var CT = Math.cos(TILT);
  var ST = Math.sin(TILT);
  var SPEED = 0.075; // radians par seconde
  var FRONT_LON = -25; // longitude face à l'écran au départ (Atlantique)
  var A0 = (-90 - FRONT_LON) * DEG;
  var BUCKETS = 6;

  // Contours très simplifiés des terres émergées, [lon, lat, lon, lat, ...].
  var LAND = [
    // Amérique du Nord
    [-168, 66, -162, 70, -156, 71.5, -140, 70, -128, 70, -115, 68, -95, 70, -88, 68, -82, 66.5, -86, 64, -94, 60,
     -92, 57, -82, 55, -79, 52, -79, 57, -77, 61, -73, 62, -70, 59, -64, 60, -61, 56, -56, 52, -59, 48, -65, 49,
     -64, 46, -66, 44, -70, 42, -74, 40.5, -76, 37, -76, 35, -81, 31, -80, 26, -81, 25, -82, 27, -83, 29, -85, 30,
     -90, 29.5, -94, 29.5, -97, 27, -97, 22, -95, 18.5, -91, 19, -90, 21, -87, 21.5, -88, 16, -84, 15, -83, 11,
     -81, 9, -78, 9, -77, 8, -80, 7.5, -83, 8, -86, 11, -88, 13.5, -92, 14.5, -96, 16, -101, 17, -105, 20,
     -106, 23.5, -110, 27, -114.5, 31.5, -112.5, 28, -110, 24, -110, 23, -112, 25, -115, 29.5, -117, 32.5,
     -121, 35, -124, 40, -124, 46, -125, 49, -131, 54, -137, 58, -147, 61, -153, 59, -158, 56, -165, 54.5,
     -158, 58, -162, 60, -166, 62, -165, 65],
    // Groenland
    [-73, 78, -60, 82, -35, 83.5, -20, 82, -18, 76, -22, 70, -30, 68, -40, 65, -44, 60, -50, 62, -54, 67, -58, 75, -68, 77],
    // Île de Baffin
    [-90, 73, -80, 74, -66, 70, -62, 66, -70, 62, -78, 65, -85, 70],
    // Cuba
    [-85, 22, -80, 23, -74, 20, -77, 20],
    // Amérique du Sud
    [-77, 8, -75, 11, -72, 12, -64, 10.5, -60, 8.5, -52, 4, -50, 0, -44, -2, -35, -5, -35, -9, -39, -14, -40, -21,
     -48, -26, -53, -34, -58, -38, -62, -41, -65, -45, -68, -50, -69, -55, -74, -52, -75, -46, -73, -38, -71, -30,
     -70, -18, -76, -14, -81, -6, -80, -2, -78, 2],
    // Eurasie
    [-9, 37, -9, 43, -2, 43.5, -4, 48, 1, 50, 4, 52, 8, 54, 8.5, 57, 10.5, 56, 11, 54.3, 14, 54.5, 20, 54.5, 22, 57,
     29, 60, 22, 60.5, 21, 64, 25, 66, 18, 62, 17, 60, 16, 56.5, 12, 56, 11, 59, 6, 58, 5, 62, 13, 66, 17, 69,
     24, 71, 30, 70, 37, 69, 44, 68, 41, 66, 50, 68, 55, 68, 60, 70, 69, 73, 75, 72, 80, 73, 88, 75, 100, 77,
     106, 78, 113, 74, 125, 73, 135, 72, 150, 71, 160, 70, 170, 70, 180, 67, 180, 65, 176, 62, 165, 60, 162, 56,
     156, 51, 155, 57, 160, 61, 150, 59, 142, 59, 136, 54, 141, 52, 140, 47, 133, 43, 129, 40, 129, 36, 126, 35,
     126, 38, 122, 40, 121, 37, 119, 35, 122, 31, 121, 28, 119, 25, 114, 22, 109, 21, 106, 20, 108, 16, 109, 12,
     107, 10.5, 105, 8.7, 101, 13, 100, 7, 103, 1.5, 100, 3, 98, 8, 98, 15, 94, 17, 91, 22, 87, 21, 80, 15, 80, 10,
     77, 8, 73, 16, 70, 21, 67, 25, 61, 25, 57, 26, 56, 24, 59, 22, 55, 17, 45, 13, 43, 16, 39, 22, 35, 28, 33, 31,
     35, 33, 36, 36, 30, 36.5, 27, 37, 26, 40, 23, 40, 24, 38, 22, 37, 21, 40, 19, 42, 15, 45, 13, 46, 16, 41,
     18, 40, 16, 38, 12, 42, 9, 44, 3, 43, 3, 42, 0, 39, -1, 37, -5, 36],
    // Grande-Bretagne, Irlande, Islande
    [-5, 50, 1, 51, 1, 53, -2, 56, -3, 58.5, -6, 58, -5, 55, -3, 54, -5, 52],
    [-10, 52, -6, 52, -6, 55, -8, 55],
    [-24, 64, -14, 64, -13, 66, -22, 66.5],
    // Afrique, Madagascar
    [-17, 15, -17, 21, -13, 27, -10, 30, -6, 35.8, 3, 37, 10, 37, 11, 33, 20, 31, 25, 32, 32, 31, 35, 28, 37, 22,
     39, 16, 43, 12, 51, 12, 48, 5, 42, -1, 40, -10, 40, -15, 35, -24, 33, -28, 28, -33, 20, -35, 18, -32, 15, -27,
     12, -18, 13, -12, 12, -5, 9, -1, 9, 4, 5, 6, -2, 5, -8, 4.5, -13, 8, -17, 12],
    [44, -25, 47, -25, 50, -16, 49, -12, 44, -16],
    // Sri Lanka, Japon, Philippines
    [80, 10, 82, 8, 81.5, 6, 80, 6],
    [130, 31, 135, 34, 140, 35, 141, 39, 142, 45.5, 145, 44, 141, 41, 140, 37, 136, 33],
    [120, 18, 122, 18, 126, 7, 124, 6, 121, 13],
    // Indonésie, Nouvelle-Guinée
    [95, 5.5, 98, 3, 104, -3, 106, -6, 102, -5, 96, 2],
    [109, 2, 111, -3, 116, -4, 119, 1, 117, 7, 113, 3],
    [105, -6, 114, -7.5, 114, -8.5, 106, -7],
    [131, -1, 138, -1.5, 147, -6, 150, -10.5, 143, -9, 138, -8, 132, -4],
    // Australie, Nouvelle-Zélande
    [114, -22, 114, -34, 118, -35, 124, -33, 131, -31.5, 137, -35, 140, -38, 146, -39, 150, -37, 153, -31,
     153, -25, 146, -19, 142, -11, 141, -17, 136, -12, 130, -11, 126, -14, 122, -18],
    [172, -34, 178, -38, 174, -41, 171, -46, 167, -46, 172, -41],
  ];

  // Points de la scène : décoratifs, pas la position réelle des serveurs.
  var NODES = [
    { label: "Vous", lat: 48.9, lon: 2.4, kind: "user", side: -1 },
    { label: "aproxy", lat: 52.5, lon: 24, kind: "edge", side: 1 },
    { label: "youtube.com", lat: 37.4, lon: -122.1, kind: "site", side: 1 },
    { label: "wikipedia.org", lat: 39.0, lon: -77.5, kind: "site", side: 1 },
    { label: "github.com", lat: -23.5, lon: -46.6, kind: "site", side: 1 },
    { label: "twitch.tv", lat: 1.35, lon: 103.8, kind: "site", side: 1 },
  ];
  var LINKS = [
    { from: 0, to: 1, solid: true, phase: 0 },
    { from: 1, to: 2, solid: false, phase: 0.15 },
    { from: 1, to: 3, solid: false, phase: 0.45 },
    { from: 1, to: 4, solid: false, phase: 0.7 },
    { from: 1, to: 5, solid: false, phase: 0.3 },
  ];

  // Boîtes englobantes des polygones, pour éviter les tests inutiles.
  var BOXES = LAND.map(function (p) {
    var b = [180, 90, -180, -90];
    for (var i = 0; i < p.length; i += 2) {
      if (p[i] < b[0]) b[0] = p[i];
      if (p[i + 1] < b[1]) b[1] = p[i + 1];
      if (p[i] > b[2]) b[2] = p[i];
      if (p[i + 1] > b[3]) b[3] = p[i + 1];
    }
    return b;
  });

  function inPoly(lon, lat, p) {
    var inside = false;
    for (var i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      var xi = p[i], yi = p[i + 1], xj = p[j], yj = p[j + 1];
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function isLand(lon, lat) {
    for (var k = 0; k < LAND.length; k++) {
      var b = BOXES[k];
      if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
      if (inPoly(lon, lat, LAND[k])) return true;
    }
    return false;
  }

  // Convention : x = cos(lat)cos(lon), y = sin(lat), z = -cos(lat)sin(lon).
  function toVec(lat, lon) {
    var c = Math.cos(lat * DEG);
    return [c * Math.cos(lon * DEG), Math.sin(lat * DEG), -c * Math.sin(lon * DEG)];
  }

  // Points répartis régulièrement sur la sphère (spirale de Fibonacci),
  // gardés seulement s'ils tombent sur une terre.
  function buildDots(n) {
    var out = [];
    var golden = Math.PI * (3 - Math.sqrt(5));
    for (var i = 0; i < n; i++) {
      var y = 1 - (i / (n - 1)) * 2;
      var r = Math.sqrt(1 - y * y);
      var th = golden * i;
      var x = Math.cos(th) * r;
      var z = Math.sin(th) * r;
      if (isLand(Math.atan2(-z, x) / DEG, Math.asin(y) / DEG)) out.push(x, y, z);
    }
    return new Float32Array(out);
  }

  NODES.forEach(function (n) {
    n.v = toVec(n.lat, n.lon);
  });
  LINKS.forEach(function (l) {
    var a = NODES[l.from].v, b = NODES[l.to].v;
    l.dist = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
  });

  var W = 0, H = 0, DPR = 1, R = 0, CX = 0, CY = 0, F = 1;
  var dots = new Float32Array(0), dotsN = 0;
  var bx = [], counts = new Int32Array(BUCKETS);
  var P = [0, 0, 0];

  // Rotation autour de l'axe vertical (angle a), puis inclinaison.
  function project(x, y, z, ca, sa, out) {
    var x1 = x * ca + z * sa;
    var z1 = -x * sa + z * ca;
    out[0] = CX + x1 * R;
    out[1] = CY - (y * CT - z1 * ST) * R;
    out[2] = y * ST + z1 * CT;
  }

  function resize() {
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return false;
    W = w;
    H = h;
    DPR = Math.min(window.devicePixelRatio || 1, 1.75);
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    if (W >= 1000) {
      // Ordinateur : globe entier dans la moitié droite du contenu (1160 px max).
      var content = Math.min(W - 40, 1160);
      R = Math.min(content * 0.22, H * 0.34, 330);
      CX = W / 2 + content * 0.27;
      CY = H * 0.5;
    } else {
      // Mobile et tablette : globe entier sous le texte (place réservée en CSS).
      R = Math.min(W * 0.33, 220);
      CX = W / 2;
      CY = H - 28 - R;
    }
    F = Math.max(0.75, Math.min(1.15, R / 480));
    var n = Math.round(Math.max(9000, Math.min(26000, R * R * 0.22)) / 1000) * 1000;
    if (n !== dotsN) {
      dotsN = n;
      dots = buildDots(n);
      var cap = dots.length / 3;
      bx = [];
      for (var b = 0; b < BUCKETS; b++) bx.push(new Float32Array(cap * 2));
    }
    return true;
  }

  function drawBackdrop(t) {
    var halo = ctx.createRadialGradient(CX, CY, R * 0.85, CX, CY, R * 1.35);
    halo.addColorStop(0, "rgba(255,45,61,0.10)");
    halo.addColorStop(1, "rgba(255,45,61,0)");
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(CX, CY, R * 1.35, 0, Math.PI * 2);
    ctx.fill();

    var disc = ctx.createRadialGradient(CX - R * 0.25, CY - R * 0.45, R * 0.05, CX, CY, R);
    disc.addColorStop(0, "#1c0c0e");
    disc.addColorStop(1, "#0b0a0b");
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(CX, CY, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.07)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.beginPath();
    ctx.ellipse(CX, CY, R * 1.16, R * 0.4, -0.32 + Math.sin(t * 0.07) * 0.04, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(CX, CY, R * 1.3, R * 0.6, 0.46 + Math.cos(t * 0.05) * 0.04, 0, Math.PI * 2);
    ctx.stroke();
  }

  function drawDots(ca, sa) {
    var b, i, k;
    for (b = 0; b < BUCKETS; b++) counts[b] = 0;
    for (i = 0; i < dots.length; i += 3) {
      var x = dots[i], y = dots[i + 1], z = dots[i + 2];
      var x1 = x * ca + z * sa;
      var z1 = -x * sa + z * ca;
      var z2 = y * ST + z1 * CT;
      if (z2 <= 0) continue;
      b = (z2 * BUCKETS) | 0;
      if (b >= BUCKETS) b = BUCKETS - 1;
      k = counts[b] * 2;
      bx[b][k] = CX + x1 * R;
      bx[b][k + 1] = CY - (y * CT - z1 * ST) * R;
      counts[b]++;
    }
    var s = Math.max(1.3, Math.min(2.6, R * 0.0055));
    var h = s / 2;
    for (b = 0; b < BUCKETS; b++) {
      var arr = bx[b], c = counts[b] * 2;
      ctx.fillStyle = "rgba(255,62,52," + (0.16 + 0.84 * ((b + 0.5) / BUCKETS)).toFixed(3) + ")";
      for (k = 0; k < c; k += 2) ctx.fillRect(arr[k] - h, arr[k + 1] - h, s, s);
    }
  }

  var ARC_STEPS = 56;
  var arcX = new Float32Array(ARC_STEPS + 1);
  var arcY = new Float32Array(ARC_STEPS + 1);
  var arcV = new Uint8Array(ARC_STEPS + 1);

  function drawLink(l, ca, sa, t) {
    var a = NODES[l.from].v, b = NODES[l.to].v, d = l.dist;
    var sinD = Math.sin(d) || 1e-6;
    var lift = 0.05 + 0.3 * (d / Math.PI);
    var i;
    for (i = 0; i <= ARC_STEPS; i++) {
      var u = i / ARC_STEPS;
      var w1 = Math.sin((1 - u) * d) / sinD, w2 = Math.sin(u * d) / sinD;
      var alt = 1 + lift * Math.sin(Math.PI * u);
      project((a[0] * w1 + b[0] * w2) * alt, (a[1] * w1 + b[1] * w2) * alt, (a[2] * w1 + b[2] * w2) * alt, ca, sa, P);
      var dx = P[0] - CX, dy = P[1] - CY;
      arcX[i] = P[0];
      arcY[i] = P[1];
      arcV[i] = P[2] > 0 || dx * dx + dy * dy > R * R ? 1 : 0;
    }
    ctx.beginPath();
    var pen = false;
    for (i = 0; i <= ARC_STEPS; i++) {
      if (!arcV[i]) {
        pen = false;
        continue;
      }
      if (pen) ctx.lineTo(arcX[i], arcY[i]);
      else ctx.moveTo(arcX[i], arcY[i]);
      pen = true;
    }
    if (l.solid) {
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(255,120,80,0.95)";
      ctx.lineWidth = 1.6 * F;
    } else {
      ctx.setLineDash([3 * F, 5 * F]);
      ctx.lineDashOffset = -t * 16;
      ctx.strokeStyle = "rgba(255,106,61,0.65)";
      ctx.lineWidth = 1.2 * F;
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Impulsion lumineuse qui parcourt la liaison.
    var p = Math.round((((t * (l.solid ? 0.35 : 0.2) + l.phase) % 1) * ARC_STEPS));
    if (arcV[p]) {
      var g = ctx.createRadialGradient(arcX[p], arcY[p], 0, arcX[p], arcY[p], 9 * F);
      g.addColorStop(0, "rgba(255,190,160,0.95)");
      g.addColorStop(1, "rgba(255,80,60,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(arcX[p], arcY[p], 9 * F, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawNode(n, ca, sa, t) {
    var v = n.v;
    project(v[0], v[1], v[2], ca, sa, P);
    if (P[2] < -0.02) return;
    var x = P[0], y = P[1];
    var alpha = Math.max(0, Math.min(1, (P[2] + 0.02) / 0.3));
    var r = (n.kind === "edge" ? 15 : 12) * F;
    ctx.globalAlpha = alpha;

    if (n.kind === "edge") {
      var glow = ctx.createRadialGradient(x, y, 0, x, y, r * 3);
      glow.addColorStop(0, "rgba(255,80,50,0.55)");
      glow.addColorStop(1, "rgba(255,80,50,0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, r * 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ff4a32";
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      // étoile à quatre branches
      var s = r * 0.55, q = r * 0.14;
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.moveTo(x, y - s);
      ctx.quadraticCurveTo(x + q, y - q, x + s, y);
      ctx.quadraticCurveTo(x + q, y + q, x, y + s);
      ctx.quadraticCurveTo(x - q, y + q, x - s, y);
      ctx.quadraticCurveTo(x - q, y - q, x, y - s);
      ctx.fill();
    } else {
      if (n.kind === "user") {
        var pulse = (t * 0.6) % 1;
        ctx.strokeStyle = "rgba(255,90,60," + (0.5 * (1 - pulse)).toFixed(3) + ")";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x, y, r + pulse * 22 * F, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = "#120a0b";
      ctx.strokeStyle = "rgba(255,106,61,0.95)";
      ctx.lineWidth = 1.3 * F;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = "rgba(255,140,110,0.95)";
      ctx.lineWidth = 1.1 * F;
      if (n.kind === "user") {
        ctx.beginPath();
        ctx.arc(x, y - r * 0.2, r * 0.26, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y + r * 0.62, r * 0.48, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      } else {
        // petit serveur : trois disques empilés
        for (var k = -1; k <= 1; k++) {
          ctx.beginPath();
          ctx.ellipse(x, y + k * r * 0.26, r * 0.34, r * 0.12, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // Étiquette encadrée en pointillés.
    var fs = Math.round(11 * F);
    ctx.font = "500 " + fs + "px " + MONO;
    var tw = ctx.measureText(n.label).width;
    var bw = tw + 14 * F, bh = fs + 12 * F;
    var gap = r + 10 * F;
    var bxp = n.side > 0 ? x + gap : x - gap - bw;
    var byp = y - bh / 2;
    roundRect(bxp, byp, bw, bh, 3);
    ctx.fillStyle = "rgba(10,10,11,0.78)";
    ctx.fill();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = "rgba(255,106,61,0.75)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(255,175,150,0.95)";
    ctx.textBaseline = "middle";
    ctx.fillText(n.label, bxp + 7 * F, byp + bh / 2 + 0.5);
    ctx.globalAlpha = 1;
  }

  function draw(t) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.translate(0, Math.sin(t * 0.8) * 7 * F);
    var a = A0 - t * SPEED;
    var ca = Math.cos(a), sa = Math.sin(a);
    drawBackdrop(t);
    drawDots(ca, sa);
    for (var i = 0; i < LINKS.length; i++) drawLink(LINKS[i], ca, sa, t);
    for (var j = 0; j < NODES.length; j++) drawNode(NODES[j], ca, sa, t);
    ctx.restore();
  }

  // Boucle d'animation, active seulement quand le globe est visible.
  var time = 0, last = 0, raf = 0, running = false, onScreen = true;

  function frame(now) {
    raf = 0;
    if (!running) return;
    var dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    time += dt;
    draw(time);
    raf = window.requestAnimationFrame(frame);
  }

  function update() {
    var should = !reduce && onScreen && !document.hidden && W > 0;
    if (should && !running) {
      running = true;
      last = 0;
      raf = window.requestAnimationFrame(frame);
    } else if (!should && running) {
      running = false;
      if (raf) window.cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  function onResize() {
    if (resize()) draw(time);
    update();
  }

  if ("ResizeObserver" in window) new ResizeObserver(onResize).observe(canvas);
  else window.addEventListener("resize", onResize);

  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      onScreen = entries[entries.length - 1].isIntersecting;
      update();
    }).observe(canvas);
  }

  document.addEventListener("visibilitychange", update);
  onResize();
})();
