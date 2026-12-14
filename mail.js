const crypto = require("crypto");
const { Pool } = require("pg");

const HOURS_24 = 24 * 60 * 60 * 1000;
const MAX_BODY_CHARS = 40_000;
const MAX_MESSAGES_PER_BOX = 25;
const MAX_ACTIVE_MAILBOXES = 200;

function safeString(value, max = 500) {
  return String(value || "").slice(0, max);
}

function parseAddress(value) {
  const match = String(value || "").match(/<([^<>\s]+@[^<>\s]+)>/);
  return (match ? match[1] : String(value || "")).trim().toLowerCase();
}

function verifyResendWebhook(rawBody, headers, secret) {
  const id = headers["svix-id"];
  const timestamp = headers["svix-timestamp"];
  const signatures = headers["svix-signature"];
  if (!id || !timestamp || !signatures || !secret) return false;
  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) return false;
  const encoded = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  let key;
  try { key = Buffer.from(encoded, "base64"); } catch { return false; }
  const digest = crypto.createHmac("sha256", key)
    .update(`${id}.${timestamp}.${rawBody.toString("utf8")}`)
    .digest("base64");
  return signatures.split(" ").some((part) => {
    const [version, signature] = part.split(",", 2);
    if (version !== "v1" || !signature) return false;
    const left = Buffer.from(digest);
    const right = Buffer.from(signature);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
  });
}

function registerMailRoutes(app) {
  const databaseUrl = process.env.DATABASE_URL;
  const domain = (process.env.MAIL_DOMAIN || "aproxy.art").trim().toLowerCase().replace(/^@/, "");
  const webhookSecret = (process.env.RESEND_WEBHOOK_SECRET || "").trim();
  const resendApiKey = (process.env.RESEND_API_KEY || "").trim();
  const enabled = Boolean(databaseUrl && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain) && webhookSecret && resendApiKey);
  const pool = databaseUrl ? new Pool({
    connectionString: databaseUrl,
    ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false },
    max: 5,
  }) : null;
  let ready = false;
  const recentCreates = new Map();

  async function ensureSchema() {
    if (!pool) return;
    await pool.query(`
      CREATE TABLE IF NOT EXISTS temp_mailboxes (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        address TEXT NOT NULL UNIQUE,
        created_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE IF NOT EXISTS temp_messages (
        id TEXT PRIMARY KEY,
        mailbox_id TEXT NOT NULL REFERENCES temp_mailboxes(id) ON DELETE CASCADE,
        sender TEXT NOT NULL,
        subject TEXT NOT NULL,
        body_text TEXT NOT NULL,
        received_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS temp_messages_mailbox_received_idx
        ON temp_messages(mailbox_id, received_at DESC);
      CREATE INDEX IF NOT EXISTS temp_mailboxes_expiry_idx ON temp_mailboxes(expires_at);
    `);
    ready = true;
  }

  ensureSchema().catch((error) => console.error("Temp mail database unavailable:", error.message));
  if (pool) {
    const cleanup = setInterval(() => {
      pool.query("DELETE FROM temp_mailboxes WHERE expires_at <= NOW()").catch((error) =>
        console.error("Temp mail cleanup failed:", error.message)
      );
    }, 10 * 60 * 1000);
    cleanup.unref();
  }

  function unavailable(res) {
    if (!enabled) return res.status(503).json({ error: "Le service de boîte temporaire n'est pas encore configuré." });
    if (!ready) return res.status(503).json({ error: "Le service démarre, réessaie dans un instant." });
    return null;
  }

  // Le webhook Resend doit être déclaré avant tout parseur JSON global.
  app.post("/api/webhooks/resend", require("express").raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
    if (!enabled || !verifyResendWebhook(req.body, req.headers, webhookSecret)) {
      return res.status(401).json({ error: "Signature de webhook invalide." });
    }
    let event;
    try { event = JSON.parse(req.body.toString("utf8")); } catch {
      return res.status(400).json({ error: "JSON invalide." });
    }
    if (event.type !== "email.received") return res.status(200).json({ ok: true });
    const emailId = safeString(event.data?.email_id, 100);
    if (!emailId || !/^[\w-]+$/.test(emailId)) return res.status(400).json({ error: "Identifiant d'e-mail invalide." });

    try {
      const response = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
        headers: { Authorization: `Bearer ${resendApiKey}` },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`Resend API a répondu ${response.status}`);
      const email = await response.json();
      const recipients = Array.isArray(email.to) ? email.to : (Array.isArray(event.data?.to) ? event.data.to : []);
      const recipientSet = [...new Set(recipients.map(parseAddress).filter((address) => address.endsWith(`@${domain}`)))];
      if (!recipientSet.length) return res.status(200).json({ ok: true });

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const address of recipientSet) {
          const box = await client.query(
            "SELECT id FROM temp_mailboxes WHERE address = $1 AND expires_at > NOW() FOR UPDATE",
            [address]
          );
          if (!box.rowCount) continue;
          const text = safeString(email.text || "", MAX_BODY_CHARS);
          const htmlFallback = safeString(email.html || "", MAX_BODY_CHARS)
            .replace(/<\/(p|div|br|li|tr|h[1-6])\s*>/gi, "\n")
            .replace(/<[^>]*>/g, " ")
            .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">");
          const body = text || htmlFallback;
          await client.query(
            `INSERT INTO temp_messages (id, mailbox_id, sender, subject, body_text, received_at)
             VALUES ($1, $2, $3, $4, $5, NOW()) ON CONFLICT (id) DO NOTHING`,
            [`${emailId}:${box.rows[0].id}`, box.rows[0].id, safeString(email.from || event.data?.from, 320),
              safeString(email.subject || event.data?.subject, 998), body]
          );
          await client.query(
            `DELETE FROM temp_messages WHERE mailbox_id = $1 AND id NOT IN
             (SELECT id FROM temp_messages WHERE mailbox_id = $1 ORDER BY received_at DESC LIMIT $2)`,
            [box.rows[0].id, MAX_MESSAGES_PER_BOX]
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally { client.release(); }
      return res.status(200).json({ ok: true });
    } catch (error) {
      console.error("Temp mail webhook failed:", error.message);
      return res.status(500).json({ error: "Traitement du message impossible." });
    }
  });

  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", tempMail: enabled && ready ? "ready" : "setup-required" });
  });

  app.post("/api/mailboxes", async (req, res) => {
    if (unavailable(res)) return;
    const ip = req.ip || "unknown";
    const now = Date.now();
    if (now - (recentCreates.get(ip) || 0) < 15_000) return res.status(429).json({ error: "Attends quelques secondes avant de créer une autre boîte." });
    recentCreates.set(ip, now);
    if (recentCreates.size > 10_000) {
      for (const [key, time] of recentCreates) if (now - time > 60 * 60 * 1000) recentCreates.delete(key);
    }
    const id = crypto.randomUUID();
    const token = crypto.randomBytes(32).toString("base64url");
    const address = `${crypto.randomBytes(8).toString("hex")}@${domain}`;
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + HOURS_24);
    try {
      const active = await pool.query("SELECT COUNT(*)::int AS total FROM temp_mailboxes WHERE expires_at > NOW()");
      if (active.rows[0].total >= MAX_ACTIVE_MAILBOXES) {
        return res.status(503).json({ error: "Toutes les boîtes temporaires sont occupées. Réessaie plus tard." });
      }
      await pool.query(
        "INSERT INTO temp_mailboxes (id, token_hash, address, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)",
        [id, crypto.createHash("sha256").update(token).digest("hex"), address, createdAt, expiresAt]
      );
      return res.status(201).json({ address, token, expiresAt: expiresAt.toISOString(), messages: [] });
    } catch (error) {
      console.error("Temp mailbox creation failed:", error.message);
      return res.status(500).json({ error: "Impossible de créer la boîte pour le moment." });
    }
  });

  app.get("/api/mailboxes", async (req, res) => {
    if (unavailable(res)) return;
    const token = safeString((req.headers.authorization || "").replace(/^Bearer\s+/i, ""), 100);
    if (!token) return res.status(401).json({ error: "Jeton de boîte manquant." });
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    try {
      const box = await pool.query(
        "SELECT id, address, expires_at FROM temp_mailboxes WHERE token_hash = $1 AND expires_at > NOW()",
        [tokenHash]
      );
      if (!box.rowCount) return res.status(404).json({ error: "Cette boîte a expiré ou n'existe plus." });
      const messages = await pool.query(
        "SELECT id, sender, subject, body_text AS text, received_at FROM temp_messages WHERE mailbox_id = $1 ORDER BY received_at DESC LIMIT $2",
        [box.rows[0].id, MAX_MESSAGES_PER_BOX]
      );
      return res.json({ address: box.rows[0].address, expiresAt: box.rows[0].expires_at, messages: messages.rows });
    } catch (error) {
      console.error("Temp mailbox read failed:", error.message);
      return res.status(500).json({ error: "Impossible de charger la boîte." });
    }
  });
}

module.exports = { registerMailRoutes };
