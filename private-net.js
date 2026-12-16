// Agents HTTP(S) du chemin unblocker qui refusent les adresses non publiques
// (boucle locale, réseaux privés, métadonnées du VPS en 169.254.169.254).
// Le contrôle porte sur l'adresse résolue, au moment de la connexion : un nom de
// domaine public qui pointe vers une IP privée est refusé aussi.
// Le relais Wisp a déjà sa propre protection équivalente (wisp-js).
const dns = require("dns");
const http = require("http");
const https = require("https");
const net = require("net");

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
]) {
  blocked.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 96], // ::, ::1 et IPv4 compatibles
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48],
  ["2001::", 32], // Teredo
  ["2002::", 16], // 6to4
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
]) {
  blocked.addSubnet(address, prefix, "ipv6");
}

function isBlockedAddress(address) {
  const ip = String(address).replace(/%.*$/, "");
  const family = net.isIP(ip);
  if (!family) return true;
  // Les IPv4 écrites en IPv6 (::ffff:10.0.0.1) suivent les règles IPv4.
  return blocked.check(ip, family === 6 ? "ipv6" : "ipv4");
}

function blockedError(host) {
  const error = new Error(`Adresse non publique refusée : ${host}`);
  error.code = "EBLOCKED";
  error.status = 403;
  return error;
}

function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err);
    const addresses = Array.isArray(address) ? address.map((item) => item.address) : [address];
    if (addresses.some(isBlockedAddress)) return callback(blockedError(hostname));
    callback(null, address, family);
  });
}

// net.connect n'appelle pas lookup quand l'hôte est déjà une adresse IP : ce cas
// est contrôlé ici. L'erreur passe par le callback, pour arriver sur l'événement
// "error" de la requête ; un throw arrêterait le serveur sur un upgrade WebSocket.
function guard(Agent) {
  return class extends Agent {
    createConnection(options, callback) {
      const host = String(options.host || "").replace(/^\[|\]$/g, "");
      if (net.isIP(host) && isBlockedAddress(host)) {
        process.nextTick(callback, blockedError(host));
        return undefined;
      }
      return super.createConnection({ ...options, lookup: guardedLookup }, callback);
    }
  };
}

// Mêmes réglages que les agents globaux de Node, qu'ils remplacent.
const AGENT_OPTIONS = { keepAlive: true, scheduling: "lifo", timeout: 5000 };

module.exports = {
  isBlockedAddress,
  httpAgent: new (guard(http.Agent))(AGENT_OPTIONS),
  httpsAgent: new (guard(https.Agent))(AGENT_OPTIONS),
};
