# AnonProxy

Serveur proxy web anonyme (style CroxyProxy) en Node.js, avec interface frontend moderne.
Prêt à être déployé sur **Render.com**.

Le serveur expose un préfixe `/proxy/` qui reécrit les URL, CSS, JS, cookies et sessions des
pages distantes, et masque les informations du client (IP, en-têtes d'identité) auprès des sites
visités. Les en-têtes bloquants (`X-Frame-Options`, `Content-Security-Policy`) sont retirés des
réponses pour permettre l'affichage dans une `<iframe>`.

## Structure du projet

```
.
├── package.json        # dépendances (express, cors, unblocker) + script "start"
├── server.js           # backend Express + middleware unblocker
├── public/
│   └── index.html      # interface (HTML/CSS/JS pur)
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
- la page est chargée via `http://localhost:3000/proxy/https://exemple.com`

Vérification rapide du serveur :

```bash
curl http://localhost:3000/health
# {"status":"ok"}
```

Tester le proxy depuis le terminal :

```bash
curl -I http://localhost:3000/proxy/https://example.com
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
  (`prefix: "/proxy/"`).
- **Limites connues d'`unblocker`** : les sites très complexes (Google, YouTube, Discord,
  Instagram…) ne fonctionnent pas correctement hors de la boîte ; les sites standards
  (articles, docs, formulaires, AJAX courant) passent bien.
- **Licence** : la dépendance `unblocker` est sous licence AGPL-3.0 — le projet qui la
  incorpore et est servi publiquement reste concerné par cette licence.
