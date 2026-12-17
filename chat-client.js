// Interface de /chat. La conversation reste dans cet onglet (sessionStorage) ;
// le serveur ne la garde pas. La clé NVIDIA n'existe que côté serveur (chat.js).
(() => {
  const STORE_KEY = "aproxy.chat";
  const MODEL_KEY = "aproxy.chatModel";
  // En dessous des limites de chat.js : les plus vieux messages sont oubliés.
  const HISTORY_MESSAGES = 20;
  const HISTORY_CHARS = 30_000;

  const $ = (id) => document.getElementById(id);
  const log = $("chatLog");
  const errorBox = $("chatError");
  const form = $("chatForm");
  const input = $("chatInput");
  const sendButton = $("chatSend");
  const newButton = $("chatNew");
  const modelSelect = $("chatModel");

  let messages = [];
  let ready = false;
  let running = null; // AbortController de la réponse en cours

  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || "[]");
    if (Array.isArray(saved)) {
      messages = saved.filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string");
    }
  } catch (e) {}

  function save() {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(messages));
    } catch (e) {}
  }

  function showError(text) {
    errorBox.textContent = text;
    errorBox.hidden = !text;
  }

  // Certains modèles écrivent leur raisonnement entre balises <think>.
  function visibleText(text) {
    return text.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trimStart();
  }

  // **gras** et `code`, en nœuds de texte : rien du modèle n'est lu comme du HTML.
  function appendInline(parent, text) {
    for (const part of text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)) {
      if (!part) continue;
      if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
        const code = document.createElement("code");
        code.textContent = part.slice(1, -1);
        parent.append(code);
      } else if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
        const strong = document.createElement("strong");
        strong.textContent = part.slice(2, -2);
        parent.append(strong);
      } else {
        parent.append(part);
      }
    }
  }

  function codeBlock(source) {
    const box = document.createElement("div");
    box.className = "chat-code";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "chat-copy";
    copy.textContent = "Copier";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(source);
        copy.textContent = "Copié !";
      } catch (e) {
        copy.textContent = "Échec";
      }
      setTimeout(() => { copy.textContent = "Copier"; }, 1400);
    });
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = source;
    pre.append(code);
    box.append(copy, pre);
    return box;
  }

  function renderText(target, text) {
    target.replaceChildren();
    // Segments impairs : blocs ``` (le dernier peut ne pas être encore fermé).
    text.split("```").forEach((segment, index) => {
      if (index % 2) {
        target.append(codeBlock(segment.replace(/^[^\n]*\n/, "").replace(/\n$/, "")));
        return;
      }
      for (const block of segment.split(/\n{2,}/)) {
        if (!block.trim()) continue;
        const heading = /^#{1,6}\s+([^\n]+)$/.exec(block.trim());
        const p = document.createElement("p");
        if (heading) {
          p.className = "chat-heading";
          appendInline(p, heading[1]);
        } else {
          appendInline(p, block.replace(/^\n+|\n+$/g, ""));
        }
        target.append(p);
      }
    });
  }

  function addBubble(role, text) {
    const bubble = document.createElement("article");
    bubble.className = "chat-message is-" + role;
    const author = document.createElement("span");
    author.className = "chat-author";
    author.textContent = role === "user" ? "Toi" : "IA";
    const body = document.createElement("div");
    body.className = "chat-text";
    if (role === "user") body.textContent = text;
    else renderText(body, text);
    bubble.append(author, body);
    log.append(bubble);
    return { bubble, body };
  }

  function drawAll() {
    log.replaceChildren();
    if (!messages.length) {
      const empty = document.createElement("div");
      empty.className = "tempmail-empty chat-empty";
      empty.textContent = "Choisis un modèle et écris ton premier message.";
      log.append(empty);
      return;
    }
    for (const message of messages) addBubble(message.role, message.content);
    log.scrollTop = log.scrollHeight;
  }

  function updateControls() {
    sendButton.textContent = running ? "Arrêter" : "Envoyer";
    sendButton.disabled = running ? false : !ready || !input.value.trim();
    newButton.disabled = !running && !messages.length;
  }

  function fitInput() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 200) + "px";
  }

  function historyToSend() {
    const kept = [];
    let total = 0;
    for (let i = messages.length - 1; i >= 0 && kept.length < HISTORY_MESSAGES; i--) {
      total += messages[i].content.length;
      if (kept.length && total > HISTORY_CHARS) break;
      kept.unshift(messages[i]);
    }
    return kept;
  }

  async function openStream(history, signal) {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: modelSelect.value, messages: history }),
      signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Une erreur est survenue.");
    }
    return response;
  }

  async function readStream(response, onEvent) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop();
      for (const event of events) {
        if (event.startsWith("data: ")) onEvent(JSON.parse(event.slice(6)));
      }
    }
  }

  async function ask(text) {
    const firstMessage = !messages.length;
    const conversation = messages;
    const controller = new AbortController();
    running = controller;
    showError("");
    if (firstMessage) log.replaceChildren();
    conversation.push({ role: "user", content: text });
    const userBubble = addBubble("user", text).bubble;
    const { bubble, body } = addBubble("assistant", "");
    body.textContent = "…";
    bubble.classList.add("is-waiting");
    log.scrollTop = log.scrollHeight;
    updateControls();

    let answer = "";
    let finished = false;
    let frame = 0;
    const draw = () => {
      frame = 0;
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
      const shown = visibleText(answer);
      if (shown) {
        bubble.classList.remove("is-waiting");
        renderText(body, shown);
      }
      if (nearBottom) log.scrollTop = log.scrollHeight;
    };

    const slow = setTimeout(() => {
      if (!answer) body.textContent = "Le modèle met du temps à répondre…";
    }, 8_000);

    let failure = "";
    try {
      const opening = openStream(historyToSend(), controller.signal);
      // Publicité : une fois par conversation, pendant que la réponse se prépare.
      if (firstMessage && window.aproxyAds) {
        window.aproxyAds.interstitial(opening, { label: "Démarrage de la conversation…" }).catch(() => {});
      }
      await readStream(await opening, (event) => {
        if (event.error) throw new Error(event.error);
        if (event.thinking && !answer) body.textContent = "Réflexion en cours…";
        if (event.text) {
          answer += event.text;
          if (!frame) frame = requestAnimationFrame(draw);
        }
        if (event.done) {
          finished = true;
          if (event.truncated) failure = "Réponse coupée : elle était trop longue. Écris « continue » pour la suite.";
        }
      });
      if (!finished) failure = "La réponse a été interrompue.";
    } catch (err) {
      if (!controller.signal.aborted) failure = err instanceof TypeError ? "Connexion perdue. Réessaie." : err.message;
    }
    clearTimeout(slow);
    if (frame) cancelAnimationFrame(frame);
    if (running === controller) running = null;
    // « Nouvelle conversation » pendant la réponse : celle-ci n'est plus affichée.
    if (messages !== conversation) return updateControls();

    const shown = visibleText(answer).trim();
    if (shown) {
      answer = shown;
      draw();
      conversation.push({ role: "assistant", content: shown });
    } else {
      // Rien reçu : on rend le message au visiteur pour qu'il puisse le renvoyer.
      conversation.pop();
      userBubble.remove();
      bubble.remove();
      if (!conversation.length) drawAll();
      if (!input.value) input.value = text;
      fitInput();
    }
    save();
    showError(failure);
    updateControls();
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (running) return running.abort();
    const text = input.value.trim();
    if (!text || !ready) return;
    input.value = "";
    fitInput();
    ask(text);
  });

  input.addEventListener("input", () => {
    fitInput();
    updateControls();
  });

  // Entrée envoie, Maj+Entrée passe à la ligne ; sans effet pendant une réponse.
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!running) form.requestSubmit();
  });

  newButton.addEventListener("click", () => {
    if (running) running.abort();
    messages = [];
    save();
    showError("");
    drawAll();
    updateControls();
    input.focus();
  });

  modelSelect.addEventListener("change", () => {
    try {
      localStorage.setItem(MODEL_KEY, modelSelect.value);
    } catch (e) {}
  });

  async function loadModels() {
    try {
      const response = await fetch("/api/chat/models");
      const data = await response.json();
      if (!data.ready || !data.models.length) throw new Error("Le chat n'est pas encore configuré.");
      let wanted = "";
      try {
        wanted = localStorage.getItem(MODEL_KEY) || "";
      } catch (e) {}
      modelSelect.replaceChildren(
        ...data.models.map((model) => new Option(`${model.name} · ${model.maker}`, model.id, false, model.id === wanted))
      );
      modelSelect.disabled = false;
      ready = true;
    } catch (err) {
      modelSelect.replaceChildren(new Option("Indisponible", ""));
      showError(err instanceof TypeError || err instanceof SyntaxError ? "Impossible de charger les modèles." : err.message);
    }
    updateControls();
  }

  drawAll();
  updateControls();
  loadModels();
})();
