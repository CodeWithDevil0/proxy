// Chat IA : relais entre /chat et l'API NVIDIA (build.nvidia.com).
// La clé (NVIDIA_API_KEY) reste dans l'environnement du serveur : elle n'est
// jamais envoyée au navigateur, ni écrite dans les logs.
const express = require("express");

const DEFAULT_BASE = "https://integrate.api.nvidia.com/v1";

// Modèles de conversation proposés. Ceux que NVIDIA retire de son catalogue
// sont masqués automatiquement ; NVIDIA_MODELS remplace cette liste.
const DEFAULT_MODELS = [
  { id: "nvidia/nemotron-3.5-lightning-30b-a3b", name: "Nemotron 3.5 Lightning 30B", maker: "NVIDIA" },
  { id: "nvidia/nemotron-3-ultra-550b-a55b", name: "Nemotron 3 Ultra 550B", maker: "NVIDIA" },
  { id: "mistralai/mistral-large-4-1t-a52b", name: "Mistral Large 4", maker: "Mistral AI" },
  { id: "moonshotai/kimi-k3.1-pro", name: "Kimi K3.1 Pro", maker: "Moonshot AI" },
  { id: "qwen/qwen4-35b-a3b", name: "Qwen4 35B", maker: "Qwen" },
  { id: "z-ai/glm-5.3-flash", name: "GLM 5.3 Flash", maker: "Z.ai" },
  { id: "minimaxai/minimax-m3.1-flash", name: "MiniMax M3.1 Flash", maker: "MiniMax" },
  { id: "google/gemma-3-12b-it", name: "Gemma 3 12B", maker: "Google" },
];

const SYSTEM_PROMPT =
  "Tu es l'assistant du site aproxy. Réponds dans la langue de l'utilisateur, clairement et sans remplissage. " +
  "Si tu n'es pas sûr d'une information, dis-le.";

const MAX_MESSAGES = 30;
const MAX_MESSAGE_CHARS = 8_000;
const MAX_TOTAL_CHARS = 32_000;
const MAX_TOKENS = 4096;
const FIRST_BYTE_TIMEOUT_MS = 60_000;
const IDLE_TIMEOUT_MS = 60_000;
const CATALOG_REFRESH_MS = 60 * 60 * 1000;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const PER_IP_MINUTE = 8;
const MAX_STREAMS_PER_IP = 2;

function readLimit(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

// Fenêtre fixe : `max` passages par clé et par période.
function createLimiter(max, windowMs) {
  const hits = new Map();
  // Les adresses IP ne restent pas en mémoire après leur période.
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (now >= entry.reset) hits.delete(key);
  }, 10 * MINUTE).unref();
  return (key) => {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now >= entry.reset) {
      hits.set(key, { count: 1, reset: now + windowMs });
      return true;
    }
    if (entry.count >= max) return false;
    entry.count += 1;
    return true;
  };
}

// req.ip vient de X-Forwarded-For, que le client peut remplir lui-même.
// Cloudflare, devant Render, écrase CF-Connecting-IP avec la vraie adresse.
function clientIp(req) {
  return String(req.headers["cf-connecting-ip"] || req.ip || "unknown");
}

// CORS est ouvert sur tout le site : sans ce contrôle, n'importe quelle page
// web pourrait consommer le quota depuis le navigateur de ses visiteurs.
function isForeignOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return req.headers["sec-fetch-site"] === "cross-site";
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true;
  }
}

function readModels() {
  const ids = (process.env.NVIDIA_MODELS || "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^[\w.-]+\/[\w.-]+$/.test(id));
  if (!ids.length) return DEFAULT_MODELS;
  return ids.map(
    (id) => DEFAULT_MODELS.find((model) => model.id === id) || { id, name: id.split("/")[1], maker: id.split("/")[0] }
  );
}

function parseMessages(input) {
  if (!Array.isArray(input) || !input.length) return { error: "Message vide." };
  if (input.length > MAX_MESSAGES) return { error: "Conversation trop longue. Commence une nouvelle conversation." };
  let total = 0;
  const messages = [];
  for (const item of input) {
    const role = item && item.role;
    const content = item && typeof item.content === "string" ? item.content.trim() : "";
    if ((role !== "user" && role !== "assistant") || !content) return { error: "Message invalide." };
    if (role === "user" && content.length > MAX_MESSAGE_CHARS) {
      return { error: `Message trop long (${MAX_MESSAGE_CHARS} caractères maximum).` };
    }
    total += content.length;
    messages.push({ role, content });
  }
  if (messages[messages.length - 1].role !== "user") return { error: "Message invalide." };
  if (total > MAX_TOTAL_CHARS) return { error: "Conversation trop longue. Commence une nouvelle conversation." };
  return { messages };
}

function upstreamError(status) {
  if (status === 429) return [429, "Le modèle est très demandé. Réessaie dans une minute ou change de modèle."];
  if (status === 404 || status === 410) return [502, "Ce modèle n'est plus disponible. Choisis-en un autre."];
  if (status === 400 || status === 422) return [502, "Ce modèle a refusé la demande. Essaie un autre modèle."];
  if (status === 401 || status === 402 || status === 403) return [503, "Le chat est momentanément indisponible."];
  return [502, "Le modèle ne répond pas. Réessaie ou change de modèle."];
}

// Lit le flux SSE de NVIDIA et appelle onData pour chaque bloc JSON.
async function readEventStream(body, onData, onChunk) {
  const decoder = new TextDecoder();
  let buffer = "";
  const handle = (line) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    onData(parsed);
  };
  for await (const chunk of body) {
    onChunk();
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    lines.forEach(handle);
  }
  handle(buffer + decoder.decode());
}

function registerChatRoutes(app) {
  const apiKey = (process.env.NVIDIA_API_KEY || "").trim();
  const baseUrl = (process.env.NVIDIA_BASE_URL || DEFAULT_BASE).trim().replace(/\/+$/, "");
  const enabled = Boolean(apiKey);
  const models = readModels();
  let available = null; // Set des identifiants du catalogue NVIDIA, null si inconnu

  const ipMinute = createLimiter(PER_IP_MINUTE, MINUTE);
  const ipDay = createLimiter(readLimit("CHAT_DAILY_PER_IP", 100), DAY);
  const siteMinute = createLimiter(readLimit("CHAT_RPM", 35), MINUTE);
  const openStreams = new Map();

  async function refreshCatalog() {
    const response = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`catalogue : HTTP ${response.status}`);
    const catalog = await response.json();
    const ids = new Set((Array.isArray(catalog.data) ? catalog.data : []).map((model) => model.id));
    if (ids.size) available = ids;
  }

  function currentModels() {
    const listed = available ? models.filter((model) => available.has(model.id)) : models;
    return listed.length ? listed : models;
  }

  if (enabled) {
    const refresh = () => refreshCatalog().catch((error) => console.error("Chat : catalogue NVIDIA illisible :", error.message));
    refresh();
    setInterval(refresh, CATALOG_REFRESH_MS).unref();
  }

  app.get("/api/chat/models", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ ready: enabled, models: enabled ? currentModels() : [] });
  });

  app.post("/api/chat", express.json({ limit: "256kb" }), async (req, res) => {
    if (!enabled) return res.status(503).json({ error: "Le chat n'est pas encore configuré." });
    if (isForeignOrigin(req)) return res.status(403).json({ error: "Origine refusée." });

    const body = req.body || {};
    const model = currentModels().find((item) => item.id === body.model);
    if (!model) return res.status(400).json({ error: "Modèle inconnu. Choisis-en un autre." });
    const { messages, error } = parseMessages(body.messages);
    if (error) return res.status(400).json({ error });

    const ip = clientIp(req);
    if ((openStreams.get(ip) || 0) >= MAX_STREAMS_PER_IP) {
      return res.status(429).json({ error: "Une réponse est déjà en cours." });
    }
    if (!ipMinute(ip)) return res.status(429).json({ error: "Trop de messages d'un coup. Attends une minute." });
    if (!ipDay(ip)) return res.status(429).json({ error: "Limite du jour atteinte. Reviens demain." });
    if (!siteMinute("site")) return res.status(429).json({ error: "Le chat est très demandé. Réessaie dans une minute." });

    openStreams.set(ip, (openStreams.get(ip) || 0) + 1);
    const abort = new AbortController();
    let timer = setTimeout(() => abort.abort(), FIRST_BYTE_TIMEOUT_MS);
    const keepAlive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => abort.abort(), IDLE_TIMEOUT_MS);
    };
    // Le visiteur ferme la page ou clique sur « Arrêter » : on coupe NVIDIA aussi.
    res.on("close", () => abort.abort());
    const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);

    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({
          model: model.id,
          messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
          max_tokens: MAX_TOKENS,
          stream: true,
        }),
        signal: abort.signal,
      });
      if (!response.ok || !response.body) {
        if (response.body) await response.body.cancel().catch(() => {});
        console.error(`Chat : NVIDIA a répondu ${response.status} pour ${model.id}`);
        const [status, message] = upstreamError(response.status);
        return res.status(status).json({ error: message });
      }

      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();

      let lastThinking = 0;
      let wrote = false;
      let truncated = false;
      let failed = false;
      await readEventStream(
        response.body,
        (event) => {
          if (event.error) failed = true;
          const choice = event.choices && event.choices[0];
          if (!choice) return;
          const delta = choice.delta || {};
          // Le raisonnement n'est pas transmis : un signal toutes les 5 s suffit
          // à l'interface et garde la connexion ouverte.
          if ((delta.reasoning_content || delta.reasoning) && Date.now() - lastThinking > 5_000) {
            lastThinking = Date.now();
            send({ thinking: true });
          }
          if (delta.content) {
            wrote = true;
            send({ text: delta.content });
          }
          if (choice.finish_reason === "length") truncated = true;
        },
        keepAlive
      );
      if (failed || !wrote) send({ error: "Le modèle n'a pas donné de réponse. Réessaie ou change de modèle." });
      else send({ done: true, truncated });
      res.end();
    } catch (err) {
      if (res.destroyed) return;
      console.error(`Chat : échec pour ${model.id} :`, err.name, err.message);
      const message = "Le modèle ne répond pas. Réessaie ou change de modèle.";
      if (!res.headersSent) return res.status(504).json({ error: message });
      send({ error: message });
      res.end();
    } finally {
      clearTimeout(timer);
      const left = (openStreams.get(ip) || 1) - 1;
      if (left > 0) openStreams.set(ip, left);
      else openStreams.delete(ip);
    }
  });

  // Corps trop gros ou JSON invalide : réponse JSON, pas la page d'erreur d'Express.
  app.use("/api/chat", (err, req, res, next) => {
    if (res.headersSent) return next(err);
    const tooLarge = err.type === "entity.too.large";
    res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? "Conversation trop longue." : "Demande invalide." });
  });

  return enabled ? `actif (${models.length} modèles)` : "désactivé (NVIDIA_API_KEY absente)";
}

module.exports = { registerChatRoutes };
