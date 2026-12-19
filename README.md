# aproxy (AnonProxy)

Site [aproxy.art](https://aproxy.art) : un serveur Node.js/Express hébergé sur un
**VPS Debian chez Qualcore Cloud**, mis à jour automatiquement depuis le dépôt GitHub
`CodeWithDevil0/proxy`, branche `main`.

**Pour mettre le site à jour** : [commit et push](#mettre-le-site-à-jour), c'est tout.
Pour le reste : [migration depuis Render](#migration-de-render-vers-le-vps-16122026),
[administration du VPS](#administrer-le-vps), [pannes](#en-cas-de-panne).

Il regroupe ces services :

| Service | Où | Section |
|---|---|---|
| Proxy web (Scramjet + Wisp, repli unblocker) | `/` | ci-dessous |
| Boîtes e-mail temporaires (24 h) | `/mail` | [Boîtes e-mail temporaires](#boîtes-e-mail-temporaires) |
| Chat IA (modèles NVIDIA, au choix) | `/chat` | [Chat IA](#chat-ia) |
| Checker d'adresse IP (données ipwho.is) | `/checker` | [Routes servies](#routes-servies) |
| Jeu Open-Aim, affiché dans une iframe depuis un autre serveur (`82.26.80.127`) | `/game` | [Routes servies](#routes-servies) |
| Publicité Adsterra, chargée d'office | accueil et `/mail` | [Publicité Adsterra](#publicité-adsterra) |

Toutes les variables d'environnement sont récapitulées dans
[Variables d'environnement](#variables-denvironnement).

### Tableaux de bord

Accès réservés au compte du propriétaire (connexion requise).

| Service | Rôle | Lien |
|---|---|---|
| GitHub | dépôt déployé (`main`) | [CodeWithDevil0/proxy](https://github.com/CodeWithDevil0/proxy) |
| Qualcore Cloud | VPS : état, pare-feu, facturation | [Espace client](https://espace.qualcore.fr) |
| Hostinger | DNS de `aproxy.art` (A vers le VPS, MX, enregistrements Resend) | [DNS aproxy.art](https://hpanel.hostinger.com/domain/aproxy.art/dns?tab=dns_records) |
| Resend | domaine de réception, webhook, clés API | [Domains](https://resend.com/domains) |
| Neon | base PostgreSQL `pmail`, branche `production` | [br-calm-shape-bjmxli7r](https://console.neon.tech/app/projects/flat-cell-56282949/branches/br-calm-shape-bjmxli7r?database=neondb) |
| Adsterra | statistiques et zones publicitaires | [Stats](https://beta.publishers.adsterra.com/stats) |
| Google AdSense | site `aproxy.art` | [AdSense](https://adsense.google.com/adsense/u/0/pub-5813643906985183/sites/detail/url=aproxy.art) |

## Mettre le site à jour

Le site suit la branche `main` sur GitHub. Un push suffit, il n'y a rien à faire
sur le VPS. Dans PowerShell :

```powershell
cd C:\Users\tomy3\Desktop\proxy-main
git pull
git add -A
git commit -m "ce que j'ai changé"
git push
```

Le site change 1 à 2 minutes après. `git pull` récupère d'abord ce qui aurait été
modifié directement sur GitHub.

Avant de pousser un gros changement, l'essayer sur le PC : voir
[Test en local](#test-en-local).

### Depuis le site GitHub, sans terminal

1. Ouvrir le [dépôt](https://github.com/CodeWithDevil0/proxy), branche `main`.
2. Ouvrir le dossier du fichier : `views/` pour une page, `public/` pour un script du
   navigateur, `public/_site/` pour une image ou le CSS.
3. **Add file → Upload files**, déposer le fichier sous **le même nom** que l'ancien,
   puis **Commit changes** sur `main`. Pour une petite correction, ouvrir le fichier
   et cliquer sur le crayon.

Le site se met à jour comme après un push. Un fichier déposé à la racine ne remplace
pas celui de `views/`. Faire ensuite `git pull` sur le PC, sinon le prochain
`git push` sera refusé.

### Ajouter une nouvelle page

Créer le fichier dans `views/` ne suffit pas. Dans `server.js`, ajouter aussi son
adresse à :

- `PAGES` : l'adresse et le nom du fichier, par exemple `"/contact": "contact.html"` ;
- `SITEMAP_PATHS` : pour que Google la trouve (facultatif).

Le plus simple est de partir d'une copie de `views/a-propos.html`, puis de changer le
titre, la description et les adresses `/a-propos` dans son `<head>`.

### Ajouter un projet ou une image sur `/about`

1. Déposer l'image dans `public/_site/projets/`, en 16:9 (960x540 conseillé), au format
   `.webp`, `.jpg` ou `.png`. Vérifier qu'elle ne montre ni pseudo, ni nom, ni onglet privé.
2. Dans `views/about.html`, copier un bloc `<article class="card project">`, ou remplacer
   le `<div class="project-media project-media-empty">` du projet par une balise
   `<img class="project-media">` comme celle d'Aproxy.

Le nom affiché en titre est `SITE_OWNER`. La page ne charge pas de publicité et n'est
pas dans le sitemap.

### Ce qui se passe après un push

1. Chaque minute, le VPS compare `main` avec la version en ligne.
2. Si elle a changé, il prépare la nouvelle version à côté : fichiers obligatoires
   (`server.js`, `private-net.js`, `package.json`, `package-lock.json`), syntaxe
   des `.js`, puis `npm ci`.
3. Il remplace l'ancienne version et redémarre le site : quelques secondes de
   coupure.
4. Si `/health` ne répond pas dans les 20 secondes environ, il remet l'ancienne
   version.

Un commit refusé n'est pas réessayé : corriger, puis pousser un nouveau commit. Un
bug qui n'empêche pas le démarrage (page mal affichée, bouton cassé) n'est pas
détecté.

### Vérifier qu'une mise à jour est passée

```powershell
ssh -t debian@aproxy.art "sudo journalctl -u aproxy-update -n 20 --no-pager"
```

| Ligne affichée | Sens |
|---|---|
| `Version 1234abc en ligne.` | mise à jour réussie |
| `commit 1234abc refusé : …` | la raison suit ; le site garde l'ancienne version |
| `GitHub injoignable ou clé refusée.` | réseau, dépôt renommé ou dépôt devenu privé |

`git log --oneline -1` donne sur le PC le numéro du dernier commit, à comparer.

### Revenir en arrière

Annule le dernier commit par un nouveau commit ; le VPS l'installe comme une mise à
jour normale :

```powershell
git revert --no-edit HEAD
git push
```

### Ce qu'un push ne met pas à jour

| Changement | À faire |
|---|---|
| Secret ou variable d'environnement | [Changer un secret](#changer-un-secret) |
| Fichier du dossier `deploy/` | [Relancer l'installation](#relancer-linstallation) |
| Version de Node.js, domaine, pare-feu | [Relancer l'installation](#relancer-linstallation) |
| Dépendance npm | `npm install <paquet>` sur le PC, puis pousser `package.json` **et** `package-lock.json` |

## Migration de Render vers le VPS (16/12/2026)

**Pourquoi.** L'offre gratuite de Render limite la bande passante et s'endort sans
visite. Un proxy consomme beaucoup de trafic.

**Pistes écartées.**

- Cloudflare Workers et Pages : leurs conditions interdisent les services de proxy
  ou de VPN, les sockets TCP d'un Worker ne peuvent pas joindre les adresses de
  Cloudflare, et le temps de calcul gratuit est trop court.
- Oracle Cloud : offre d'essai, refusée.

**Choix.** Qualcore Cloud, VPS S : 2 vCPU, 4 Go de RAM, 40 Go de disque, Debian 13,
2,99 € par mois sans engagement, serveur en France.

| | Avant (Render) | Maintenant (VPS) |
|---|---|---|
| HTTPS | géré par Render | Caddy, certificat Let's Encrypt renouvelé seul |
| Démarrage et redémarrage | Render | systemd, service `aproxy` |
| Déploiement | push sur `main` | push sur `main`, vérifié chaque minute par le VPS |
| Secrets | onglet Environment | `/etc/aproxy.env` sur le VPS |
| Logs | tableau de bord | `journalctl` en SSH |
| Anti-veille | nécessaire | inutile, le site tourne en continu |
| Base, e-mails, chat | Neon, Resend, NVIDIA | inchangés |

**Étapes faites.**

1. Commande du VPS, ouverture des ports 22, 80 et 443 dans l'onglet Pare-feu de
   Qualcore.
2. Installation avec `deploy/install.sh` sur `test.aproxy.art`.
3. Copie des secrets de Render dans `/etc/aproxy.env`.
4. Vérification du site de test, puis bascule des DNS chez Hostinger.
5. Installation relancée pour `aproxy.art` et `www.aproxy.art`.
6. Mise à jour automatique activée avec `deploy/enable-auto-update.sh`.

**DNS chez Hostinger.** Seuls les deux enregistrements `A` ont changé. Les MX et les
enregistrements Resend font marcher `/mail` : ne pas les supprimer.

| Type | Nom | Valeur |
|---|---|---|
| A | `@` | `82.26.80.144` |
| A | `www` | `82.26.80.144` |

**Ajouts dans le code.** `private-net.js` bloque l'accès au réseau interne du VPS
par le proxy, et la variable `HOST` limite Node à `127.0.0.1`.

**Limites de l'offre.** Le trafic est illimité avec un usage équitable : au-delà
d'environ 50 Mbit/s de moyenne sur 24 heures (500 Go par jour), Qualcore prévient,
puis peut limiter à 25 Mbit/s. Le propriétaire du VPS répond de ce que font les
visiteurs du proxy.

## Administrer le VPS

Les commandes `ssh` se lancent depuis le PC ; les autres, une fois connecté :

```powershell
ssh debian@aproxy.art
```

| Emplacement | Contenu |
|---|---|
| `/opt/aproxy` | code en ligne, remplacé à chaque mise à jour : ne rien y modifier |
| `/etc/aproxy.env` | secrets et variables, lisible par root seulement |
| `/opt/node` | Node.js 24 |
| `/etc/caddy/Caddyfile` | domaines et HTTPS, écrit par `install.sh` |
| `/etc/aproxy-update/config` | dépôt et branche suivis |
| `/usr/local/sbin/aproxy-update` | script de mise à jour |
| `/var/lib/aproxy-update` | numéro du commit en ligne, dernier commit refusé |

| Besoin | Commande |
|---|---|
| État du site | `systemctl status aproxy` |
| Logs du site en direct | `sudo journalctl -u aproxy -f` |
| Logs HTTPS | `sudo journalctl -u caddy -n 50 --no-pager` |
| Redémarrer le site | `sudo systemctl restart aproxy` |
| Mettre à jour sans attendre | `sudo aproxy-update` |
| Suspendre les mises à jour | `sudo systemctl disable --now aproxy-update.timer` |
| Reprendre les mises à jour | `sudo systemctl enable --now aproxy-update.timer` |
| Place sur le disque, mémoire | `df -h /` et `free -h` |

### Changer un secret

```bash
sudo nano /etc/aproxy.env
sudo systemctl restart aproxy
```

Dans nano : `Ctrl+O` puis Entrée pour enregistrer, `Ctrl+X` pour quitter. Une
variable par ligne, sans espace autour du `=`. Ne jamais mettre un secret dans un
fichier du projet : le dépôt GitHub est public.

### Relancer l'installation

Nécessaire après un changement dans `deploy/`, ou pour mettre à jour Node.js 24. Les
secrets sont conservés.

```bash
rm -rf ~/proxy-main
curl -fsSL https://github.com/CodeWithDevil0/proxy/archive/refs/heads/main.tar.gz | tar -xz -C ~
sudo bash ~/proxy-main/deploy/install.sh aproxy.art www.aproxy.art
sudo bash ~/proxy-main/deploy/enable-auto-update.sh
```

Le premier domaine sert le site, les suivants redirigent vers lui.

### Repartir sur un VPS neuf

1. Prendre un VPS Debian 12 ou 13 et ouvrir les ports 22, 80 et 443 chez l'hébergeur.
2. Faire pointer les enregistrements `A` de `@` et `www` vers sa nouvelle adresse IP.
   Caddy en a besoin pour obtenir le certificat.
3. Lancer les commandes de [Relancer l'installation](#relancer-linstallation).
4. Remplir les [secrets](#changer-un-secret). Les valeurs se retrouvent dans Neon,
   Resend et NVIDIA : garder une copie de `/etc/aproxy.env` dans un gestionnaire de
   mots de passe.
5. Vérifier que `https://aproxy.art/api/health` répond `"tempMail":"ready"`.
6. Mettre à jour l'hébergeur dans `views/mentions-legales.html` et
   `views/confidentialite.html`.

### Protections en place

- `server.js` n'écoute que sur `127.0.0.1` ; Caddy est le seul point d'entrée public
  et retire l'en-tête `CF-Connecting-IP` envoyé par les visiteurs.
- Pare-feu `ufw` : seuls SSH, 80 et 443 sont ouverts.
- Ports sortants 25, 465 et 587 bloqués : `/wisp/` est public et pourrait sinon
  servir à envoyer du spam depuis l'adresse IP du VPS.
- `private-net.js` empêche `/proxy/<url>` et `?__cpo=` d'atteindre le réseau interne
  du VPS. `wisp-js` fait de même pour `/wisp/`.
- Un push ne peut modifier ni le pare-feu, ni Caddy, ni le service systemd.

### Si le dépôt redevient privé

Le VPS ne peut plus le lire sans clé. Le relancer avec l'adresse SSH :

```bash
sudo bash ~/proxy-main/deploy/enable-auto-update.sh git@github.com:CodeWithDevil0/proxy.git
```

Le script affiche une clé à ajouter sur GitHub (**Settings → Deploy keys**, sans
accès en écriture). Relancer ensuite la même commande.

### En cas de panne

| Symptôme | À vérifier |
|---|---|
| Site inaccessible | `systemctl status aproxy caddy`, puis les logs ; état du VPS chez Qualcore |
| Erreur `502` | le site est arrêté : `sudo journalctl -u aproxy -n 50 --no-pager` |
| Erreur de certificat | enregistrements `A` chez Hostinger, ports 80 et 443 ouverts, logs de Caddy |
| `/mail` indique « pas encore configuré » | variables de la partie mail dans `/etc/aproxy.env` |
| `/chat` désactivé | `NVIDIA_API_KEY` dans `/etc/aproxy.env` |
| Push sans effet | [Vérifier qu'une mise à jour est passée](#vérifier-quune-mise-à-jour-est-passée) |
| `git push` refusé | `git pull`, puis recommencer |

## Pourquoi le frontend ne peut pas être hébergé ailleurs

Un Service Worker ne peut contrôler que des URL de **sa propre origine** :
l'interface, `/sw.js`, les bundles et le préfixe `/~/sj/` doivent être servis par le
même hôte.

Deux chemins de proxy cohabitent dans le même service.

## 1. Scramjet — `/~/sj/<controllerId>/<frameId>/<url>` (chemin par défaut)

Le navigateur installe un **Service Worker** à la racine du proxy. Ce worker
intercepte chaque requête réseau émise par la page proxifiée — `fetch`, `XHR`,
`WebSocket`, segments DASH/HLS passés à `MediaSource`, `importScripts`, workers —
et la fait passer par la chaîne :

```
page  ->  Service Worker (Scramjet)
      ->  transport epoxy (WASM, pile TLS dans le navigateur)
      ->  WebSocket Wisp  (wss://<host>/wisp/)
      ->  relais TCP (wisp-js côté serveur)
      ->  site distant
```

L'interception a lieu au niveau requête, pas au niveau texte : les URL
construites à l'exécution par le JavaScript du site sont prises en charge sans
être devinées depuis le HTML. C'est la condition pour que les sites type
YouTube et Twitch chargent leurs flux.

La poignée de main TLS est faite par le WASM epoxy **dans le navigateur** : le
site distant voit une session TLS normale, le serveur ne relaie que des octets
TCP et ne réécrit aucun en-tête.

Le préfixe `/~/sj/<controllerId>/<frameId>/` est généré à l'exécution par le
`Controller` côté page. Le serveur ne le connaît pas et n'a donc rien à y
servir : une requête qui l'atteint signifie que le Service Worker ne contrôle
pas la page, et elle est redirigée vers `/`.

## 2. unblocker — `/<chemin>?__cpo=<base64url(origin)>` et `/proxy/<url>`

Réécriture de texte côté serveur (HTML, en-têtes `Location`, `srcset`, JS
inline). Conservé pour les pages statiques et les liens déjà partagés. Les
cookies des sites distants sont tenus côté serveur (cookie jar en mémoire), les
en-têtes d'identité du client (IP, `Forwarded`…) sont retirés et l'origine
envoyée aux sites est celle du site cible. Les en-têtes `X-Frame-Options` et
`Content-Security-Policy` sont retirés des réponses pour permettre l'affichage
dans une `<iframe>`.

Ce chemin ne suit pas les URL dynamiques : il ne tient pas YouTube ni Twitch.

## Barre d'adresse : URL ou recherche

`normalizeUrl()` dans `public/proxy-client.js` décide ce que devient la saisie :

- `http://…` ou `https://…` : ouvert tel quel ;
- un nom d'hôte plausible, sans espace (`youtube.com`, `fr.wikipedia.org/wiki/X`,
  `localhost:8080`, une IPv4 ou une IPv6 entre crochets) : préfixé de `https://` ;
- tout le reste (`chat mignon`, `minecraft`…) : recherche
  `https://duckduckgo.com/?q=<saisie>`.

Un hôte est reconnu s'il a au moins deux libellés et une extension en lettres
(2 à 63) ou punycode (`xn--…`). DuckDuckGo plutôt que Google, car Google répond
par un captcha aux IP de datacenter comme celle du VPS.

## Correctif YouTube : View Transitions désactivées

Sur `youtube.com/watch`, l'onglet plantait (`STATUS_BREAKPOINT`) une dizaine de
secondes après l'ouverture, dans Chrome 158 comme dans Edge 159, seulement à
travers le proxy. Avec les symboles de Chrome, le crash a été localisé sur un
`CHECK` du compositor :

```
cc::draw_property_utils::UpdateRenderTarget   (cc/trees/draw_property_utils.cc:792)
CHECK(!resource_to_node.contains(node.view_transition_element_resource_id))
```

Le lecteur YouTube lance `document.startViewTransition()`. Dans l'iframe du
proxy, Chromium se retrouve avec deux nœuds pour le même élément de transition
et tue l'onglet.

Correctif : `public/page-shim.js` retire `Document.prototype.startViewTransition`
avant que les scripts de la page s'exécutent. YouTube détecte l'absence de l'API
et change de vue sans animation. Le serveur sert ce fichier suivi du
`controller.inject.js` d'origine sous `/controller/aproxy.inject.js`, et
`proxy-client.js` le déclare comme `injectPath` : le controller le place en tête
de chaque page proxifiée. Le nom finit par `inject.js` pour que Scramjet le
masque dans les traces d'erreur de la page (`maskedfiles`).

Pistes écartées pendant l'enquête (le crash persistait) : flag `sourcemaps`
(désactivé quand même, il alourdit les gros scripts), MediaSource et décodage
vidéo, pubs et modules du lecteur, flux de réponse, flags Scramjet, JIT V8,
versions alpha de Scramjet 3.0.0 / controller 0.2.0.

## Extension Chess Advisor sur chess.com

Sur `chess.com`, le proxy fait tourner l'extension Chess Advisor (Stockfish 16 :
flèches, score, jeu automatique). Un site ne peut pas installer d'extension Chrome ;
`public/chess-extension.js` exécute donc ses scripts dans la page d'aproxy et leur
donne le document de l'iframe. Le visiteur n'a rien à installer, quel que soit son
navigateur, et le calcul se fait chez lui.

- **Pages concernées** : le bouton Chess Advisor apparaît sur tout chess.com.
  L'analyse tourne contre l'ordinateur et le coach, sur les problèmes, les leçons et
  en analyse (`ALLOWED_PATH`). Elle est en pause ailleurs, dont les parties contre
  quelqu'un : l'aide d'un moteur y est interdite par Chess.com.
- **Mettre l'extension à jour** : recopier `content.js`, `overlay.js`, `popup.js`,
  `lib/logic.js`, `engine/chess.global.js` dans `public/extensions/chess/`, et
  `engine/stockfish-nnue-16-single.js` dans `public/extensions/chess/engine/`. Ces
  fichiers sont des copies, sans modification.
- **Moteur** : le `.wasm` et le réseau de 40 Mo viennent du paquet npm `stockfish`
  (version épinglée : les noms de fichiers en dépendent). Ils sont téléchargés quand
  un échiquier apparaît, puis gardés en cache un an par le navigateur.
- **Réglages du visiteur** : `localStorage`, clé `aproxy.chessSettings`.
- **Plateau** : si l'image des cases ou des pièces manque, `repairBoard()` les
  redessine avec le thème par défaut de chess.com. Le thème choisi par le visiteur
  n'est alors pas repris.
- **Cloudflare** : chess.com peut afficher une vérification anti-robot à travers le
  proxy. Elle n'est pas contournée ; tant qu'elle bloque, l'échiquier n'apparaît pas.

## CSS ajouté par nœud texte

Scramjet réécrit les `url(...)` du CSS posé par `textContent`, `innerHTML` ou
`insertRule`, mais pas celui ajouté par `style.append(document.createTextNode(css))`.
Une adresse relative pointait alors vers aproxy (404) : images de fond manquantes.
`public/page-shim.js` surveille les `<style>` et réécrit ces nœuds sur place. Restent
non couverts : `cssRules[i].style.backgroundImage = …` et `attributeStyleMap`.

## Structure du projet

```
.
├── package.json              # dépendances + script "start"
├── server.js                 # Express : assets Scramjet, relais Wisp, unblocker, __cpo, pages, publicité
├── mail.js                   # boîtes e-mail temporaires : API, webhook Resend, PostgreSQL
├── private-net.js            # chemin unblocker : refus des adresses IP non publiques
├── deploy/                   # VPS Debian, hors mise à jour automatique
│   ├── install.sh            # installe Node.js, Caddy, le service et le pare-feu
│   ├── enable-auto-update.sh # active le suivi de la branche main
│   ├── aproxy-update.*       # script, service et timer de mise à jour
│   ├── aproxy.service        # service systemd du site
│   └── aproxy.env.example    # modèle de /etc/aproxy.env, sans valeurs secrètes
├── chat.js                   # chat IA : relais vers l'API NVIDIA, limites d'usage
├── views/                    # pages rendues par le serveur (marqueurs <!--...--> remplacés)
│   ├── index.html            # interface du proxy + page d'accueil (hero, FAQ…)
│   ├── mail.html             # /mail
│   ├── chat.html             # /chat
│   ├── checker.html          # /checker
│   ├── game.html             # /game
│   ├── about.html            # /about (présentation, projets)
│   ├── guide.html            # /guide
│   ├── a-propos.html         # /a-propos
│   ├── conditions.html       # /conditions
│   ├── confidentialite.html  # /confidentialite
│   ├── mentions-legales.html # /mentions-legales
│   └── partials/             # header.html, footer.html communs
├── public/
│   ├── _site/                # site.css, motion.js, globe.js, ads.js, logotext.png, logo-mark.png, favicon-32x32.png
│   ├── mail-client.js        # interface de /mail (création, actualisation toutes les 10 s)
│   ├── chat-client.js        # interface de /chat (choix du modèle, réponse au fil de l'eau)
│   ├── checker-client.js     # interface de /checker (appel à ipwho.is)
│   ├── chess-extension.js    # lance l'extension Chess Advisor sur chess.com
│   ├── extensions/chess/     # scripts de l'extension, copiés tels quels
│   ├── page-shim.js          # correctif exécuté en tête de chaque page proxifiée (View Transitions)
│   ├── proxy-client.js       # Controller Scramjet + câblage de l'interface (module ES)
│   ├── sw.js                 # Service Worker (servi à la racine, scope /)
│   └── unblocker-client.js   # script client patché du chemin unblocker
├── .gitignore
└── README.md
```

Les bundles navigateur ne sont pas dans le dépôt : `server.js` les sert
directement depuis `node_modules`.

| Route | Source |
|---|---|
| `/scramjet/*` | `@mercuryworkshop/scramjet/path` → `scramjetPath` |
| `/controller/*` | `@mercuryworkshop/scramjet-controller/path` → `controllerPath` |
| `/epoxy/*` | `@mercuryworkshop/epoxy-transport` → `dist/` |

## Routes servies

| Route | Rôle |
|---|---|
| `/` | interface + page d'accueil |
| `/mail` | boîte e-mail temporaire (`noindex`) |
| `/checker` | Checker d'IP publique et informations réseau estimées |
| `/game` | jeu Open-Aim en iframe (serveur du jeu séparé) |
| `/about` | « About me » : présentation et projets |
| `/guide`, `/a-propos`, `/conditions`, `/confidentialite`, `/mentions-legales` | pages de contenu |
| `POST /api/mailboxes` | crée une boîte ; rend l'adresse et un jeton (1 création / 15 s par IP) |
| `GET /api/mailboxes` | messages de la boîte (`Authorization: Bearer <jeton>`) |
| `POST /api/webhooks/resend` | webhook Resend `email.received`, signature Svix vérifiée |
| `/chat` | chat IA |
| `GET /api/chat/models` | modèles proposés, et `ready: false` si la clé manque |
| `POST /api/chat` | envoie la conversation, rend la réponse en flux (`text/event-stream`) |
| `/api/health` | `{"status":"ok","tempMail":"ready"}` ou `"setup-required"` |
| `/_site/*` | CSS, animations, globe, logos PNG et favicon (cache 1 an avec `?v=`) |
| `/favicon.ico` | favicon 32x32 (PNG) |
| `/robots.txt`, `/sitemap.xml` | consignes d'exploration, sitemap des pages publiques et URLs canoniques sur `https://aproxy.art` |
| `/~/sj/<controllerId>/<frameId>/<url>` | pages proxifiées (servies par le Service Worker) |
| `/sw.js` | Service Worker, `Cache-Control: no-store` |
| `/controller/aproxy.inject.js` | `page-shim.js` + `controller.inject.js`, injecté dans chaque page proxifiée (`no-cache`) |
| `/scramjet/*`, `/controller/*`, `/epoxy/*` | bundles navigateur depuis `node_modules` |
| `wss://<host>/wisp/` | relais TCP Wisp (upgrade WebSocket) |
| `/proxy/<url>`, `/<chemin>?__cpo=…` | chemin unblocker |
| `/health` | `{"status":"ok"}` |
| `/_site/slot/<taille>` | page d'annonce Adsterra (`728x90`, `320x50`, `300x250`, `160x600`, `native`), chargée en iframe sandbox |
| `/ads.txt` | ligne AdSense si `ADSENSE_CLIENT` est défini, sinon 404 |

## Publicité Adsterra

Active par défaut ; `ADS=off` la coupe entièrement. Les zones (codes publics de
l'éditeur `aproxy.art`) sont dans l'objet `ADSTERRA` de `server.js`.

| Format | Où | Comment |
|---|---|---|
| Bannière 728x90 / 320x50 | accueil, sous le défilant | `728x90` à partir de 768 px de large, `320x50` en dessous |
| Native | accueil, avant la FAQ | iframe `/_site/slot/native`, qui envoie sa hauteur à la page |
| Bannière 160x600 | accueil, colonne gauche de la FAQ (sous le titre, reste visible au défilement) | au-dessus de 900 px de large seulement ; pour la retirer, mettre en commentaire la ligne `data-ad-slot="skyscraper"` de `views/index.html` |
| Bannière 300x250 | `/mail`, fenêtre de 5 s au clic sur « Créer une adresse » | `aproxyAds.interstitial()` appelée par `mail-client.js` |
| Bannière 300x250 | accueil et barre du proxy, fenêtre de 5 s à chaque URL ou recherche envoyée (formulaires, suggestions) | `aproxyAds.interstitial()` appelée par `navigate()` de `proxy-client.js` ; le site se charge derrière pendant ce temps, et la fenêtre se ferme aussitôt si le proxy échoue |
| Bannière 300x250 | `/chat`, fenêtre de 5 s au premier message de chaque conversation | `aproxyAds.interstitial()` appelée par `chat-client.js` ; la réponse se prépare derrière |
| Lien direct (Smartlink) | `/mail`, nouvel onglet au clic sur « Créer une adresse », et nulle part ailleurs | `aproxyAds.openDirectLink()` appelée par `mail-client.js` avant tout `await` (sinon bloqué par le navigateur) ; 1 onglet par 24 h et par visiteur (`localStorage` `aproxy.directLinkAt`) ; URL dans `ADS_DIRECT_LINK`, vide = rien ne s'ouvre |

Le script popunder d'Adsterra n'est plus chargé : il pose un calque
transparent sur toute la page et s'ouvrait au premier clic, n'importe où. Le
Smartlink se crée dans Adsterra (**Websites → Direct Link / Smartlink**) ; son
URL va dans `ADS_DIRECT_LINK`.

- `server.js` remplace `<!--ADS_HEAD-->` (toutes les pages) par la config
  `window.APROXY_ADS` et `public/_site/ads.js`.
- Chaque bannière tourne dans une iframe `/_site/slot/<taille>` qui contient le
  code Adsterra d'origine : leur globale `atOptions` ne se mélange pas d'une
  bannière à l'autre.
- **Une annonce ne peut pas remplacer la page d'aproxy.** Toutes les iframes
  d'annonces sont en `sandbox` sans `allow-top-navigation` (attribut dans
  `ads.js`, en-tête CSP sur la route). Un clic ouvre un nouvel onglet.
  - Bloc natif : pas de `allow-same-origin`, isolation complète. Comme
    `document.cookie` et `localStorage` y sont interdits, `adMemoryStorage()`
    (`server.js`) les remplace par un stockage en mémoire : sans lui, le bloc
    plante et reste vide.
  - Bannières : `allow-same-origin` est nécessaire, sinon le cadre reste vide
    (Adsterra écrit dans une sous-iframe `about:blank`). Limite : une bannière
    peut encore lire la page d'aproxy, et un script qui viserait exprès ce
    sandbox pourrait le retirer. Pour une isolation complète, servir
    `/_site/slot/` depuis un sous-domaine.
- **Les annonces sont chargées d'office**, sans bandeau de consentement depuis le
  15/12/2026. L'ancienne clé `localStorage` `aproxy.adsConsent` n'est plus lue :
  un ancien refus ne bloque plus rien. La section 4 de `/confidentialite` décrit
  ce fonctionnement.
- Jamais de publicité dans les pages proxifiées : les zones sont dans `#welcome`,
  masqué pendant la navigation, et le lien direct n'est que sur `/mail`.

## Google AdSense

Désactivé par défaut. Il s'active par variables d'environnement ([Changer un
secret](#changer-un-secret)) :

| Variable | Exemple | Rôle |
|---|---|---|
| `ADSENSE_CLIENT` | `ca-pub-1234567890123456` | identifiant éditeur ; charge `adsbygoogle.js`, la balise `google-adsense-account` et active `/ads.txt` |
| `ADSENSE_SLOT` | `1234567890` | optionnel ; affiche un bloc d'annonces responsive sur l'écran d'accueil |

`server.js` remplace les marqueurs `<!--ADSENSE_HEAD-->` et `<!--ADSENSE_SLOT-->`
des pages de `views/` au moment de les servir (le bloc apparaît sur l'accueil et
au milieu du guide). Une valeur mal formée est ignorée avec un avertissement
dans les logs, et la ligne `AdSense :` du démarrage indique l'état.

- Les annonces ne sont posées que sur l'interface, **jamais injectées dans les
  pages proxifiées**.
- Sans `ADSENSE_SLOT`, seul le script est chargé. Les annonces automatiques se
  configurent dans la console AdSense, et ce sont elles qui décident du
  placement, éventuellement par-dessus l'iframe.
- Visiteurs de l'EEE et du Royaume-Uni : Google exige une plateforme de
  consentement certifiée. Activez le message RGPD dans AdSense,
  **Confidentialité et messages**. Aucun code supplémentaire n'est requis.
- La validation du site par AdSense dépend de leurs règles : le contenu
  éditorial (accueil, guide, FAQ) et les pages légales sont là pour ça.

## Informations légales

Les pages Conditions, Confidentialité, Mentions légales et À propos affichent
ces valeurs. Les valeurs par défaut sont dans `server.js` (`DEFAULT_OWNER`,
`DEFAULT_CONTACT`, `DEFAULT_SOURCE_URL` vide) ; une variable d'environnement les
remplace. La ligne `Pages légales :` des logs indique ce qui est utilisé.

| Variable | Défaut | Rôle |
|---|---|---|
| `SITE_OWNER` | `Deuxvilles` | éditeur et directeur de la publication |
| `SITE_CONTACT` | `contact@aproxy.art` | adresse de contact (lien `mailto:`) — doit réellement recevoir les e-mails |
| `SITE_SOURCE_URL` | — | lien public vers le code source ; sans lui, les pages proposent le code « sur simple demande » à `SITE_CONTACT` et le pied de page n'a pas de lien |

## Boîtes e-mail temporaires

La page `/mail` crée une adresse temporaire et sa boîte expire 24 heures après
sa création. Les messages sont affichés en texte brut et conservés dans
PostgreSQL ; le serveur efface les boîtes expirées au plus tard lors du prochain
cycle de nettoyage (10 minutes), et les refuse immédiatement après l'heure
d'expiration. Le stockage est plafonné à 200 boîtes actives, 25 messages par
boîte et 40 000 caractères par message. Les pièces jointes ne sont pas stockées.

La réception utilise Resend Inbound et un webhook `email.received`. Ajoute ces
variables dans `/etc/aproxy.env` sur le VPS (et en local si besoin) :

| Variable | Rôle |
|---|---|
| `DATABASE_URL` | URL PostgreSQL persistante (par exemple Neon) |
| `DATABASE_SSL` | mettre `false` uniquement pour une base locale sans TLS ; TLS est activé par défaut |
| `MAIL_DOMAIN` | domaine complet des adresses ; `aproxy.art` par défaut, `mail.aproxy.art` pour séparer la réception |
| `RESEND_API_KEY` | clé API Resend, nécessaire pour récupérer le contenu reçu |
| `RESEND_WEBHOOK_SECRET` | secret `whsec_…` du webhook Resend |

Dans Resend, vérifie le domaine de réception et crée un webhook public vers
`https://aproxy.art/api/webhooks/resend` avec l'événement `email.received`.
Configure les enregistrements MX indiqués par Resend pour le sous-domaine
choisi. Le code valide la signature Svix, limite la taille et la quantité des
messages, puis n'affiche que leur texte échappé comme texte brut.

Les adresses sont générées à la demande quand le visiteur clique sur « Créer une
adresse ». Pour utiliser directement `@aproxy.art`, configure les DNS à la racine
du domaine (`@`) avec les valeurs fournies par Resend. Les MX de la racine
déterminent la réception de toutes les adresses `@aproxy.art`; garde un sous-domaine
si tu veux préserver un autre service e-mail pour le domaine principal.

La boîte visible par l'utilisateur expire en 24 heures. Resend conserve aussi
les données entrantes selon la rétention de son propre forfait ; sa page de
tarifs indique actuellement 30 jours. Ce traitement fournisseur doit être
pris en compte dans l'information de confidentialité avant la mise en service.

### Configuration en place

- Base : projet Neon `pmail`, branche `production`, tables `temp_mailboxes` et
  `temp_messages` (créées aussi par `mail.js` au démarrage si elles manquent ;
  les messages sont supprimés avec leur boîte).
- DNS chez Hostinger, domaine vérifié dans Resend. MX de `aproxy.art` constaté :
  `10 receive-euw1.forge.rmta.net`.
- Webhook Resend : `https://aproxy.art/api/webhooks/resend`, événement
  `email.received`.

### Pièges à éviter

| Variable | Doit commencer par | Erreur constatée sinon |
|---|---|---|
| `RESEND_WEBHOOK_SECRET` | `whsec_` (Webhooks → l'endpoint → **Signing secret**) | une clé API `re_…` à cette place : chaque livraison reçoit `401 Signature de webhook invalide.` |
| `RESEND_API_KEY` | `re_` | une clé en **Sending access** ne peut pas lire les mails reçus : livraison en `500`, log `Resend API a répondu 401` ou `403`. Il faut **Full access** |

`mail.js` n'active le service que si `DATABASE_URL`, `MAIL_DOMAIN`,
`RESEND_WEBHOOK_SECRET` et `RESEND_API_KEY` sont tous définis ; sinon
`/api/health` répond `setup-required` et la création de boîte renvoie `503`.

### Tester de bout en bout

1. `https://aproxy.art/api/health` doit répondre `"tempMail":"ready"`.
2. Sur `/mail`, cliquer sur « Créer une adresse » et copier l'adresse.
3. Lui envoyer un e-mail depuis une autre boîte (Gmail par exemple).
4. Le message apparaît dans Resend, **Emails → Receiving**, puis dans `/mail`
   en moins de 10 secondes.

### Diagnostic

Si le mail est dans Resend mais pas sur `/mail`, ouvrir la livraison du webhook
dans Resend (**Webhooks** → l'endpoint) et lire la réponse :

| Réponse | Cause | Correction |
|---|---|---|
| `401 Signature de webhook invalide.` | `RESEND_WEBHOOK_SECRET` ne correspond pas au secret de cet endpoint | recopier le `whsec_…` exact, sans guillemets, puis redémarrer le site |
| `500 Traitement du message impossible.` | lecture du mail chez Resend ou écriture en base | lire la ligne `Temp mail webhook failed: …` dans `sudo journalctl -u aproxy` |
| `200 {"ok":true}` sans message affiché | adresse inconnue ou boîte expirée | vérifier que l'adresse est celle d'une boîte active |
| aucune livraison | webhook non abonné à `email.received`, ou mauvaise URL | corriger l'endpoint |

Après correction, rejouer la livraison depuis Resend : chaque tentative porte un
nouvel horodatage, et les doublons sont ignorés (`ON CONFLICT DO NOTHING`).

## Chat IA

`/chat` discute avec les modèles de l'API NVIDIA (build.nvidia.com). Le
navigateur parle à `/api/chat` ; `chat.js` ajoute la clé et appelle NVIDIA. La
clé n'est jamais envoyée au navigateur, ni écrite dans les logs ou le dépôt.

| Variable | Défaut | Rôle |
|---|---|---|
| `NVIDIA_API_KEY` | — | clé `nvapi-…` ; sans elle, le chat est désactivé |
| `NVIDIA_MODELS` | 2 modèles Nemotron (`chat.js`) | modèles proposés, séparés par des virgules (`éditeur/modèle`) |
| `CHAT_RPM` | `35` | messages par minute pour tout le site ; à régler sous la limite de la clé |
| `CHAT_DAILY_PER_IP` | `100` | messages par jour et par visiteur |
| `NVIDIA_BASE_URL` | `https://integrate.api.nvidia.com/v1` | autre API compatible OpenAI, ou faux serveur pour les tests |

- Le catalogue NVIDIA est relu toutes les heures : un modèle retiré disparaît de
  la liste.
- Un modèle qui n'a rien renvoyé au bout de 25 s est abandonné, avec un message
  qui propose d'en changer. La fenêtre de pub se ferme à 5 s dans tous les cas.
- Limites fixes : 8 messages par minute et 2 réponses à la fois par visiteur,
  30 messages et 32 000 caractères par conversation. Les appels venant d'un
  autre site sont refusés. Les compteurs sont en mémoire et repartent de zéro au
  redémarrage.
- La conversation reste dans l'onglet (`sessionStorage`) ; le serveur ne
  l'enregistre pas.

## Anti-veille (inutile sur le VPS)

Sur le VPS, rien n'est lancé : `RENDER_EXTERNAL_URL` n'existe pas. Ce mécanisme ne
sert qu'en cas de retour sur l'offre gratuite de Render.

L'offre gratuite de Render arrête le service après 15 minutes sans requête
entrante. Au démarrage, `server.js` programme un appel à
`$RENDER_EXTERNAL_URL/health` (variable fournie par Render) toutes les
3 minutes ; la requête repasse par la frontière de Render et compte comme du
trafic entrant. La ligne `Anti-veille :` des logs indique la cible.

| Variable | Défaut | Rôle |
|---|---|---|
| `KEEPALIVE_URL` | `RENDER_EXTERNAL_URL` | adresse de base à appeler, par exemple `https://aproxy.art` |
| `KEEPALIVE_INTERVAL_MIN` | `3` | intervalle en minutes, de 1 à 14 |
| `KEEPALIVE` | — | `off` pour désactiver |

En local, sans ces variables, rien n'est lancé. Un service gratuit allumé en
continu consomme environ 744 heures par mois sur les 750 heures gratuites du
compte Render.

## Style et animations

`public/_site/site.css` (thème noir et rouge) et `public/_site/motion.js`
(apparitions au défilement, halo sur les cartes, boutons magnétiques, FAQ
animée, barre de lecture). Chaque page ajoute la classe `js` dans `<head>` avant
d'afficher quoi que ce soit, pour éviter un flash. Tout le mouvement est coupé
si le système demande moins d'animations (`prefers-reduced-motion`).

Le fond de l'accueil est un globe en points dessiné par `public/_site/globe.js`
(canvas 2D, sans dépendance) : continents en points rouges, liaisons en
pointillés « Vous → aproxy → sites ». Les positions des nœuds sont décoratives.
Sur ordinateur, le globe est à droite du texte ; sur mobile, il est sous le
formulaire. L'animation s'arrête quand le globe sort de l'écran, quand un site
est ouvert dans le proxy ou quand l'onglet est caché. Une image coûte environ
2 ms de dessin.

## Performances

- **Compression** : `server.js` compresse en brotli (ou gzip selon le
  navigateur) les pages, `/_site/*`, `proxy-client.js` et les bundles
  Scramjet/epoxy. Chaque fichier n'est compressé qu'une fois, puis gardé en
  mémoire (48 Mo maximum). Mesure locale : 2,6 Mo bruts deviennent 0,96 Mo
  transférés (−63 %), dont `epoxy/index.mjs` qui passe de 1,7 Mo à 675 Ko.
- **Cache navigateur** :
  - Les pages appellent leurs fichiers avec `?v=<empreinte>`, calculée au
    démarrage à partir de leur contenu ; ces URL sont en cache un an
    (`immutable`), et l'empreinte change d'elle-même au déploiement suivant.
  - Les bundles Scramjet, controller et epoxy, épinglés, sont en cache un jour.
  - Les pages HTML sont en `no-cache` (revalidation à chaque visite).
  - `sw.js` est en `no-store`.
- Les grands halos flous animés (`filter: blur` sur des calques plein écran),
  coûteux pour le GPU, ont été retirés.

## Versions épinglées — ne pas mettre à jour à l'aveugle

`@mercuryworkshop/scramjet`, `@mercuryworkshop/scramjet-controller` et
`@mercuryworkshop/epoxy-transport` forment un jeu assorti et sont épinglés sans
accent circonflexe.

Point important : **epoxy 3.x est requis ici**, alors que la version 2.x serait
requise avec `bare-mux`. Les deux lignes implémentent des interfaces
différentes :

| | interface | compagnon |
|---|---|---|
| `epoxy-transport` 2.x (tag npm `legacy`) | `BareTransport` de `bare-mux`, `headers` = objet | Ultraviolet |
| `epoxy-transport` 3.x | `ProxyTransport` de `proxy-transports`, `headers` itérable | Scramjet |

Prendre la mauvaise fait échouer chaque requête sur
`TypeError: headers is not iterable`, visible côté navigateur uniquement comme
une page d'erreur, sans aucune connexion dans les logs `/wisp/`.

`@titaniumnetwork-dev/ultraviolet` et `@mercuryworkshop/bare-mux` ont été
retirés du projet : voir « Historique » plus bas.

## Variables d'environnement

Toutes se règlent sur le VPS dans `/etc/aproxy.env` ([Changer un
secret](#changer-un-secret)). Ne jamais les committer : le dépôt est public. `.env`
est dans `.gitignore`, et `deploy/aproxy.env.example` ne contient aucune valeur
secrète.

| Variable | Obligatoire | Rôle | Section |
|---|---|---|---|
| `DATABASE_URL` | pour `/mail` | PostgreSQL (Neon) | Boîtes e-mail |
| `DATABASE_SSL` | non | `false` seulement pour une base locale sans TLS | Boîtes e-mail |
| `MAIL_DOMAIN` | pour `/mail` | domaine des adresses, `aproxy.art` | Boîtes e-mail |
| `RESEND_API_KEY` | pour `/mail` | clé `re_…` en **Full access** | Boîtes e-mail |
| `RESEND_WEBHOOK_SECRET` | pour `/mail` | secret `whsec_…` du webhook | Boîtes e-mail |
| `NVIDIA_API_KEY` | pour `/chat` | clé `nvapi-…` | Chat IA |
| `NVIDIA_MODELS`, `NVIDIA_BASE_URL`, `CHAT_RPM`, `CHAT_DAILY_PER_IP` | non | modèles et limites du chat | Chat IA |
| `ADS` | non | `off` coupe la publicité Adsterra | Publicité Adsterra |
| `ADS_DIRECT_LINK` | non | URL https du Smartlink Adsterra, ouvert au clic sur « Créer une adresse » | Publicité Adsterra |
| `ADSENSE_CLIENT`, `ADSENSE_SLOT` | non | AdSense, désactivé par défaut | Google AdSense |
| `PUBLIC_SITE_URL` | non | origine HTTPS des URLs canoniques, de `robots.txt` et de `sitemap.xml` ; `https://aproxy.art` par défaut | — |
| `SITE_OWNER`, `SITE_CONTACT`, `SITE_SOURCE_URL` | non | pages légales | Informations légales |
| `KEEPALIVE`, `KEEPALIVE_URL`, `KEEPALIVE_INTERVAL_MIN` | non | anti-veille | Anti-veille |
| `HOST`, `PORT` | fournies par `aproxy.service` | adresse et port d'écoute, `127.0.0.1:3000` | — |

Une clé ou un secret collé ailleurs (conversation, capture, ticket) doit être
considéré comme exposé : le révoquer dans Resend et en créer un nouveau.

## Test en local

Prérequis : Node.js 18+.

Sans les variables de la partie mail, le proxy et le site fonctionnent ; sur
`/mail`, la création de boîte répond « Le service de boîte temporaire n'est pas
encore configuré. » Les annonces Adsterra ne s'affichent
pas en local : les zones sont liées au domaine `aproxy.art`.

```bash
npm install
npm start
```

Ouvrez [http://localhost:3000](http://localhost:3000). `http://localhost` est un
contexte sécurisé : le Service Worker s'enregistre. Sur toute autre machine ou
nom d'hôte, **HTTPS est obligatoire**, sinon l'enregistrement échoue et le
bandeau rouge de l'interface l'indique.

Vérification du serveur :

```bash
curl http://localhost:3000/health
# {"status":"ok"}
```

Vérification que les bundles sont bien exposés :

```bash
curl -I http://localhost:3000/scramjet/scramjet.js
curl -I http://localhost:3000/scramjet/scramjet.wasm   # Content-Type: application/wasm
curl -I http://localhost:3000/controller/controller.api.js
curl -I http://localhost:3000/controller/controller.sw.js
curl -I http://localhost:3000/epoxy/index.mjs
curl -I http://localhost:3000/sw.js
```

## État vérifié

Vérifié en local sur `http://localhost:3000` (Node v24.20.0), comparé à la même
page chargée en direct dans le même navigateur :

| | direct | via le proxy |
|---|---|---|
| règles CSS, plus grosse feuille (`ytmainappweb`) | 19 778 | **19 778** |
| `getComputedStyle(ytd-masthead).height` | `56px` | **`56px`** |
| `getComputedStyle(ytd-app).display` | `block` | **`block`** |
| feuilles bloquées | — | 0 |

Également vérifié :

- le Service Worker `/sw.js` s'enregistre à l'état `activated` sur le scope
  `/`, et la page est contrôlée ;
- `$scramjet` et `$scramjetController` (`Controller`, `Frame`, `config`,
  `versionInfo`) sont présents ;
- `https://www.youtube.com/` s'affiche entièrement mis en forme dans l'iframe ;
- `https://www.twitch.tv/` s'affiche entièrement mis en forme (586 Ko de HTML,
  1 784 règles CSS, thème clair appliqué) ;
- le relais Wisp ouvre de vraies connexions TCP sortantes, y compris vers les
  hôtes de segments `rr*.googlevideo.com` construits à l'exécution par le
  lecteur ;
- `wisp-js` refuse les cibles en boucle locale et sur plages privées (code de
  fermeture 72), protection SSRF active par défaut.

Non vérifié : la lecture vidéo jusqu'au bout. Les connexions vers
`*.googlevideo.com` partent mais se terminent en `ECONNRESET` sur la machine de
test, dont le réseau est filtré. À confirmer en production.

### Vérifié le 14/12/2026

- **YouTube `/watch`** (Node v26.15.0, Edge 159 et Chrome 158 sans interface) :
  sans correctif, crash à chaque essai vers 10-15 s ; avec `page-shim.js`, trois
  essais de 50 s sans crash, plus un essai dans un navigateur intégré. Confirmé
  ensuite en production par l'utilisateur.
- **Boîtes e-mail** en production : un mail envoyé depuis Gmail arrive dans
  Resend, passe le webhook et s'affiche sur `/mail`.
- **Signature du webhook** en local : bon secret `200`, autre secret `401`,
  sans en-têtes Svix `401`.
- **Publicité** en local (ancienne version, avec bandeau) : rien n'est chargé avant le choix ; après Accepter, la
  bannière et la native sont posées, la fenêtre 300x250 de `/mail` dure 5 s puis
  se ferme, le popunder n'est présent que sur `/mail` ; refus et consentement
  expiré (plus de 6 mois) se comportent comme prévu. L'affichage réel des
  annonces reste à vérifier sur `aproxy.art`.

## Historique : pourquoi Ultraviolet a été retiré

La version précédente utilisait `@titaniumnetwork-dev/ultraviolet` +
`@mercuryworkshop/bare-mux`. YouTube se chargeait et son JavaScript tournait,
mais la page s'affichait en HTML nu : `<select>` déplié, `<input type="file">`
visible, logo géant.

Mesuré à l'époque, page proxifiée contre témoin direct :

| | direct | via Ultraviolet |
|---|---|---|
| octets reçus pour `ytmainappweb.base_module` | 3 223 422 | 3 223 422 |
| règles dans le CSSOM, plus grosse feuille | 19 778 | 3 499 |
| `getComputedStyle(ytd-masthead).height` | `56px` | `auto` |

Écarté par la mesure : le transport (octets complets au bit près), le
réécriveur CSS d'Ultraviolet (`uv.rewriteCSS()` appelé à la main sur ces 3,2 Mo
rendait 19 778 règles sans erreur), une course au chargement (3 499 règles à
chaque rechargement, trois essais sur trois), et le Shadow DOM (YouTube tourne
sous ShadyDOM en direct comme à travers le proxy). Restait la livraison de la
réponse CSS par le Service Worker d'Ultraviolet, qui coupait cette feuille de
façon déterministe.

Ultraviolet est par ailleurs déprécié sur npm au profit de Scramjet. Le passage
à Scramjet ramène le compte de règles à l'identique du témoin direct.

Un second défaut a été corrigé au passage et reste valable : epoxy négociait
Wisp **v1**, sans contrôle de flux. Sous la centaine de requêtes parallèles de
YouTube, le serveur jetait des flux
(`received a DATA packet for a stream which doesn't exist`) et des ressources
revenaient en 500.

## Limites connues

- **DRM** : les flux protégés par Widevine/EME (Netflix, certaines vidéos
  YouTube) ne jouent pas à travers un proxy — la licence est liée à l'origine
  réelle. Ce n'est pas contournable côté serveur.
- **Réputation de l'IP** : les IPs de datacenter (celle du VPS) déclenchent les
  protections anti-robot de Google. Attendez-vous à des captchas sur les
  connexions de compte. Constaté :
  - YouTube affiche parfois « Sign in to confirm you're not a bot » ;
  - la connexion à un compte Google échoue à travers le proxy ;
  - Google Recherche répond par un captcha (d'où DuckDuckGo par défaut).

  Ce n'est pas un bug du code, et ces protections ne sont pas contournées.
- **Bandeau cookies de YouTube** : selon la localisation de l'IP, YouTube
  affiche son bandeau de consentement et met la vidéo en pause tant qu'on n'a
  pas fait de choix.
- **View Transitions** : désactivées dans toutes les pages proxifiées (voir
  [Correctif YouTube](#correctif-youtube--view-transitions-désactivées)). Les
  sites qui les utilisent changent de vue sans animation.
- **`/wisp/` est un relais TCP brut** ouvert à qui connaît l'URL du service.
  Le trafic sortant compte dans l'usage équitable du VPS.
- **Cookies du chemin unblocker** : en mémoire, non persistants entre les
  redémarrages du service. Cloisonnés par visiteur via le cookie de session
  `__apx_sid` (HttpOnly, aléatoire, 128 bits) ; sessions purgées après 24 h
  d'inactivité, 5 000 sessions et 200 sites par session au plus. Les cookies
  propres au domaine d'aproxy (`__apx_sid`, AdSense, consentement) sont retirés
  des requêtes envoyées aux sites distants.
- **Licences**, relevées dans les `package.json` installés :

  | paquet | version | licence |
  |---|---|---|
  | `@mercuryworkshop/scramjet` | 2.1.0 | AGPL-3.0-only |
  | `@mercuryworkshop/scramjet-controller` | 0.1.0 | AGPL-3.0-only |
  | `@mercuryworkshop/epoxy-transport` | 3.0.2 | AGPL-3.0-only |
  | `unblocker` | 2.3.1 | AGPL-3.0 |
  | `@mercuryworkshop/wisp-js` | 0.5.4 | LGPL-3.0-or-later |
  | `express` | 4.22.3 | MIT |
  | `cors` | 2.8.6 | MIT |
  | `pg` | 8.23.1 | MIT |
  | `stockfish` | 16.0.0 | GPL-3.0 |

  Un service AGPL servi publiquement oblige à proposer le code source
  correspondant à ses utilisateurs, modifications comprises.
