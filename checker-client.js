(() => {
  const start = document.getElementById("checkerStart");
  const status = document.getElementById("checkerStatus");
  const error = document.getElementById("checkerError");
  const result = document.getElementById("checkerResult");
  const copy = document.getElementById("checkerCopy");
  const put = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value || "Non disponible";
  };

  function displayValue(...values) {
    return values.filter((value) => value !== undefined && value !== null && String(value).trim()).join(", ");
  }

  async function checkIp() {
    start.disabled = true;
    start.textContent = "Détection en cours…";
    status.textContent = "Recherche…";
    error.hidden = true;
    result.hidden = true;

    try {
      const response = await fetch("https://ipwho.is/?lang=fr&fields=ip,success,type,continent,country,region,city,flag.emoji,connection.asn,connection.org,connection.isp,timezone.id,timezone.utc", {
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(response.status === 429 ? "Le service de localisation a atteint sa limite temporaire. Réessaie plus tard." : "Le service de localisation ne répond pas pour le moment.");

      const data = await response.json();
      if (!data.success || !data.ip) throw new Error("Impossible de détecter cette adresse IP. Réessaie dans un instant.");

      put("checkerIp", data.ip);
      put("checkerLocation", displayValue(data.flag && data.flag.emoji, data.city, data.region, data.country));
      put("checkerIsp", data.connection && data.connection.isp);
      put("checkerOrg", data.connection && data.connection.org);
      put("checkerAsn", data.connection && data.connection.asn ? `AS${data.connection.asn}` : "");
      put("checkerType", data.type);
      put("checkerTimezone", displayValue(data.timezone && data.timezone.id, data.timezone && data.timezone.utc ? `UTC${data.timezone.utc}` : ""));
      put("checkerUpdated", `Informations récupérées le ${new Date().toLocaleString("fr-FR")}. La géolocalisation IP reste indicative.`);
      copy.disabled = false;
      result.hidden = false;
      status.textContent = "Terminé";
      start.textContent = "Actualiser les informations";
    } catch (err) {
      error.textContent = err.name === "TimeoutError" ? "La détection prend trop de temps. Vérifie ta connexion puis réessaie." : err.message || "Une erreur est survenue pendant la détection.";
      error.hidden = false;
      status.textContent = "Indisponible";
      start.textContent = "Réessayer";
    } finally {
      start.disabled = false;
    }
  }

  start.addEventListener("click", checkIp);
  copy.addEventListener("click", async () => {
    const ip = document.getElementById("checkerIp").textContent;
    try {
      await navigator.clipboard.writeText(ip);
      copy.textContent = "Copiée !";
      window.setTimeout(() => (copy.textContent = "Copier l'IP"), 1600);
    } catch (_) {
      copy.textContent = "Copie impossible";
      window.setTimeout(() => (copy.textContent = "Copier l'IP"), 1800);
    }
  });
})();
