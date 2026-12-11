const path = require("path");
const express = require("express");
const cors = require("cors");
const Unblocker = require("unblocker");

const app = express();
const PORT = process.env.PORT || 3000;

// Derrière le reverse proxy de Render (TLS terminé à la frontière), le serveur Node
// reçoit du HTTP : sans cela, unblocker génère des redirections en "http://" ce qui
// déclenche un Mixed Content bloqué par le navigateur (chargement infini dans l'iframe).
// Avec "trust proxy", req.protocol lit X-Forwarded-Proto et renvoie "https".
app.set("trust proxy", true);

// Retire des réponses proxifiées les en-têtes qui bloquent l'affichage dans une <iframe>.
// (unblocker supprime déjà le CSP standard ; on couvre aussi X-Frame-Options et les variantes.)
function stripFramingHeaders(data) {
  const headers = data.headers || {};
  delete headers["x-frame-options"];
  delete headers["content-security-policy"];
  delete headers["content-security-policy-report-only"];
}

// Retire les en-têtes qui exposent l'identité/réseau du client auprès du site distant :
// le site voit uniquement l'IP du serveur proxy (ex: celle de Render).
function stripClientIdentity(data) {
  const headers = data.headers || {};
  const identityHeaders = [
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-real-ip",
    "true-client-ip",
    "cf-connecting-ip",
    "client-ip",
  ];
  for (const name of identityHeaders) delete headers[name];
}

const unblocker = new Unblocker({
  prefix: "/proxy/",
  requestMiddleware: [stripClientIdentity],
  responseMiddleware: [stripFramingHeaders],
});

app.use(cors());

// Doit être l'un des premiers app.use() : unblocker intercepte /proxy/<url>
app.use(unblocker);

// Route de santé pour Render / monitors
app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

// Frontend statique (public/index.html) sur la route principale
app.use(express.static(path.join(__dirname, "public")));

const server = app.listen(PORT, () => {
  console.log(`Proxy server listening on http://localhost:${PORT}`);
});

// Permet à unblocker de proxifier les WebSockets
server.on("upgrade", unblocker.onUpgrade);
