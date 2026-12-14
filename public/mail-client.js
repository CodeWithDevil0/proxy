(() => {
  const TOKEN_KEY = "aproxy.tempMail.token";
  const $ = (id) => document.getElementById(id);
  const address = $("mailAddress");
  const status = $("mailStatus");
  const expiry = $("mailExpiry");
  const error = $("mailError");
  const messages = $("mailMessages");
  const create = $("createMailbox");
  const refresh = $("refreshInbox");
  const copy = $("copyAddress");
  let token = sessionStorage.getItem(TOKEN_KEY) || "";
  let currentAddress = "";
  let expiresAt = 0;
  let busy = false;

  function showError(text) {
    error.textContent = text;
    error.hidden = !text;
  }

  function setBusy(value) {
    busy = value;
    refresh.disabled = value || !token;
    create.disabled = value;
    create.textContent = value ? "Chargement…" : (token ? "Nouvelle adresse" : "Créer une adresse");
  }

  function readableDate(value) {
    return new Date(value).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
  }

  async function request(url, options) {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Une erreur est survenue.");
    return data;
  }

  function drawMessages(items) {
    messages.replaceChildren();
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "tempmail-empty";
      empty.textContent = "Aucun message reçu pour le moment. La boîte s'actualise automatiquement.";
      messages.append(empty);
      return;
    }
    for (const item of items) {
      const card = document.createElement("article");
      card.className = "tempmail-message";
      const head = document.createElement("div");
      head.className = "tempmail-message-head";
      const title = document.createElement("h3");
      title.textContent = item.subject || "(sans objet)";
      const date = document.createElement("time");
      date.dateTime = item.received_at;
      date.textContent = readableDate(item.received_at);
      const sender = document.createElement("p");
      sender.className = "tempmail-sender";
      sender.textContent = `De : ${item.sender || "inconnu"}`;
      const body = document.createElement("pre");
      body.className = "tempmail-body";
      body.textContent = item.text || "(message sans texte)";
      head.append(title, date);
      card.append(head, sender, body);
      messages.append(card);
    }
  }

  async function loadInbox(silent = false) {
    if (!token || busy) return;
    setBusy(true);
    try {
      const data = await request("/api/mailboxes", { headers: { Authorization: `Bearer ${token}` } });
      currentAddress = data.address;
      expiresAt = new Date(data.expiresAt).getTime();
      address.textContent = currentAddress;
      copy.disabled = false;
      status.textContent = `${data.messages.length} message${data.messages.length === 1 ? "" : "s"}`;
      drawMessages(data.messages);
      showError("");
      if (!silent) status.setAttribute("data-updated", `Actualisée à ${new Date().toLocaleTimeString("fr-FR")}`);
    } catch (err) {
      if (/expiré|n'existe plus/i.test(err.message)) {
        sessionStorage.removeItem(TOKEN_KEY);
        token = "";
        currentAddress = "";
        expiresAt = 0;
        address.textContent = "Crée une adresse pour commencer";
        status.textContent = "Boîte expirée";
        expiry.textContent = "";
        copy.disabled = true;
        refresh.disabled = true;
        drawMessages([]);
      }
      if (!silent) showError(err.message);
    } finally { setBusy(false); }
  }

  create.addEventListener("click", async () => {
    // Lien direct publicitaire : avant tout await, pour garder le geste du clic.
    if (window.aproxyAds) window.aproxyAds.openDirectLink();
    showError("");
    setBusy(true);
    try {
      const creating = request("/api/mailboxes", { method: "POST" });
      // Publicité 300x250 pendant la création, si le visiteur l'a acceptée (_site/ads.js).
      const data = window.aproxyAds
        ? await window.aproxyAds.interstitial(creating, { label: "Création de ta boîte…" })
        : await creating;
      token = data.token;
      sessionStorage.setItem(TOKEN_KEY, token);
      currentAddress = data.address;
      expiresAt = new Date(data.expiresAt).getTime();
      address.textContent = currentAddress;
      copy.disabled = false;
      status.textContent = "Boîte prête · actualisation automatique";
      drawMessages([]);
      updateExpiry();
    } catch (err) { showError(err.message); }
    finally { setBusy(false); }
  });

  refresh.addEventListener("click", () => loadInbox());
  copy.addEventListener("click", async () => {
    if (!currentAddress) return;
    try {
      await navigator.clipboard.writeText(currentAddress);
      copy.textContent = "Copiée !";
      setTimeout(() => { copy.textContent = "Copier"; }, 1400);
    } catch { showError("La copie automatique a échoué. Sélectionne l'adresse pour la copier."); }
  });

  function updateExpiry() {
    if (!token || !expiresAt) return;
    const remaining = Math.max(0, expiresAt - Date.now());
    const hours = Math.floor(remaining / 3_600_000);
    const minutes = Math.floor((remaining % 3_600_000) / 60_000);
    expiry.textContent = remaining ? `Expire dans ${hours} h ${minutes} min` : "La boîte expire…";
  }

  if (token) loadInbox(true);
  setInterval(() => { updateExpiry(); loadInbox(true); }, 10_000);
})();
