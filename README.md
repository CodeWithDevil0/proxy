# AnonProxy

Serveur proxy web anonyme (style CroxyProxy) en Node.js, avec interface frontend moderne.
Prêt à être déployé sur **Render.com**.

Le serveur expose deux schémas d'URL pour les pages distantes :

- **`/<chemin réel>?__cpo=<base64url(origin)>`** (format CroxyProxy, utilisé par
  l'interface) — l'URL du navigateur garde le vrai chemin du site, ce qui permet aux SPA
  (TikTok, Twitch, YouTube…) de lire un `location.pathname` correct. Exemple :
  `/explore?__cpo=aHR0cHM6Ly93d3cudGlrdG9rLmNvbQ` = `https://www.tiktok.com/explore`.
- **`/proxy/<url complète>`** (schéma classique d'unblocker) — reste accepté en parallèle.

Les URL du HTML proxifié, les en-têtes `Location` et les requêtes `fetch`/`pushState` sont
automatiquement réécrits dans le format `?__cpo=`. Les cookies des sites distants sont gérés
côté serveur (cookie jar), les en-têtes d'identité du client (IP, `Forwarded`…) sont retirés
et l'origine envoyée aux sites est celle du site cible. Les en-têtes bloquants
(`X-Frame-Options`, `Content-Security-Policy`) sont retirés des réponses pour permettre
l'affichage dans une `<iframe>`.

## Structure du projet

```
.
├── package.json              # dépendances (express, cors, unblocker) + script "start"
├── server.js                 # backend Express + middleware unblocker + schéma __cpo
├── public/
│   ├── index.html            # interface (HTML/CSS/JS pur)
│   └── unblocker-client.js   # script client patché (servi par server.js)
├── .gitignore
└── README.md
```

## Test en local

Prérequis : Node.js 18+.

```bash
npm install
npm start
```

Ouvrez ensuite [http://localhost:3000](http://localhost:3000) :

- l'interface s'affiche sur la route `/`
- saisissez une URL (ex: `exemple.com` — `https://` est ajouté automatiquement)
- la page est chargée au format `http://localhost:3000/<chemin>?__cpo=<origin encodée>`

Vérification rapide du serveur :

```bash
curl http://localhost:3000/health
# {"status":"ok"}
```

Tester les deux schémas depuis le terminal :

```bash
# schéma classique
curl -I http://localhost:3000/proxy/https://example.com

# schéma path-based (format CroxyProxy)
curl -I "http://localhost:3000/explore?__cpo=$(printf 'https://www.tiktok.com' | base64 | tr '+/' '-_' | tr -d '=')"
```

## Déploiement sur Render.com

1. Poussez le projet sur un dépôt GitHub (le dossier `node_modules` est ignoré) :

   ```bash
   git init
   git add .
   git commit -m "AnonProxy"
   git remote add origin <url-de-votre-depot>
   git push -u origin main
   ```

2. Sur [Render](https://dashboard.render.com) : **New → Web Service** et connectez le dépôt.

3. Configurez le service :

   | Champ            | Valeur          |
   |------------------|-----------------|
   | Runtime          | Node            |
   | Build Command    | `npm install`   |
   | Start Command    | `npm start`     |
   | Instance Type    | Free (ou plus)  |

4. **Create Web Service** : Render injecte automatiquement la variable `PORT`
   (`process.env.PORT || 3000` dans `server.js` gère l'écoute).

5. Une fois déployé, votre interface est accessible sur
   `https://<nom-du-service>.onrender.com` et la route de santé sur
   `https://<nom-du-service>.onrender.com/health`.

### Frontend hébergé ailleurs (optionnel)

Si l'interface n'est pas servie par le même serveur que le proxy, renseignez la variable en
haut de `public/index.html` :

```js
const BACKEND_URL = "https://mon-proxy.onrender.com"; // "" = même serveur
```

## Notes

- **Configuration** : le préfixe du proxy est défini dans `server.js`
  (`prefix: "/proxy/"`), le paramètre d'origine s'appelle `__cpo`.
- **Cookies** : tenus côté serveur par site distant (cookie jar en mémoire, non persistant
  entre les redémarrages du service).
- **Limites connues** :
  - la réputation de l'IP du serveur compte : les IPs de datacenter (Render) peuvent
    déclencher occasionnellement les protections anti-robot de Google/YouTube ;
  - les connexions (OAuth Google, Twitch…) restent difficilement possibles via un proxy
    (domaines de redirection différents) ;
  - les Service Workers et Web Workers des sites lourds échouent volontairement ou sont
    partiellement supportés.
- **Licence** : la dépendance `unblocker` est sous licence AGPL-3.0 — le projet qui la
  incorpore et est servi publiquement reste concerné par cette licence.
