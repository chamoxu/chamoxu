# Architecture

Plateforme privée de vente de contenu multimédia : catalogue, achat à l'unité, abonnement « Gold », demandes sur-mesure, messagerie temps réel et analyses. Monolithe Node.js volontairement simple (une instance, SQLite, disque local) avec des frontières nettes pour migrer ensuite.

## Vue d'ensemble

```
Navigateur (SPA vanilla JS, sans build)
   │  HTTP JSON (/api)   WebSocket (/ws)   GET /d/:token   GET /media/preview/:id
   ▼
Express 5 ─ en-têtes de sécurité/CSP ─ session cookie ─ CSRF ─ routes
   ├─ auth.js        scrypt, sessions en base (jeton haché), limitation de débit
   ├─ routes/content catalogue public, CRUD admin, upload, liens de téléchargement
   ├─ routes/shop    checkout, commandes, abonnement, webhook Stripe, route /d/:token
   ├─ routes/requests  demandes sur-mesure (acheteur + admin)
   ├─ routes/messages  messagerie (REST) ; hub.js pousse en temps réel
   ├─ routes/admin   hub de commandes, ventes & abonnés, analyses
   ├─ commerce.js    CŒUR MÉTIER : droits d'accès, commandes, abonnements, renouvellements
   ├─ payments/      fournisseur « mock » (dev) ou « stripe » — même interface
   └─ storage.js     fichiers privés + aperçus (sharp) ; validation par signature binaire
SQLite (node:sqlite, WAL)  ·  DATA_DIR/{app.db, private/, previews/, tmp/}
```

Règle d'or : **tout ce qui donne accès à un fichier passe par `commerce.canAccess()`**, et les fournisseurs de paiement n'appellent que `markOrderPaid` / `recordRenewal`. Changer de PSP ne touche pas la logique métier.

## Modèle de données (`server/db.js`)

| Table | Rôle |
|---|---|
| `users` | rôle `admin`/`buyer`, statut d'abonnement (`none/active/canceled/expired`), `subscription_until`, auto-renouvellement, ids Stripe |
| `content` | titre, slug, catégorie, prix (centimes), `source_path` (interne), `status` publié/privé, `access` standard/gold, champs SEO, `sort_order` |
| `tags`, `content_tags` | organisation par tags |
| `orders` | montant, statut, `type` (single/subscription/custom), `is_renewal`, période d'abonnement, référence fournisseur |
| `entitlements` | droit durable (user × contenu) créé au paiement ou à la livraison sur-mesure |
| `custom_requests` | description, statut `pending→quoted→paid→delivered` (ou declined/canceled), prix proposé, commande liée, contenu livré |
| `messages` | expéditeur, destinataire, corps, horodatage, `read_at` |
| `download_tokens` | jeton haché, utilisateur, contenu, expiration, utilisations restantes |
| `content_events`, `search_log` | vues / clics / téléchargements et recherches (base des analyses) |
| `sessions`, `webhook_events` | sessions (jeton haché) ; idempotence des webhooks |

Les montants sont des **entiers en centimes**. Les dates sont en millisecondes UTC.

## Flux clés

**Achat unique** : `POST /api/checkout/content/:id` → commande `pending` → URL de paiement → webhook (ou confirmation mock) → `markOrderPaid` (transaction : commande payée + `entitlement`) → l'acheteur demande un lien (`POST /content/:id/download-link`) → `GET /d/:token`.

**Abonnement Gold** : le contenu `access=gold` est accessible tant que `subscription_until > maintenant` (statuts `active` ou `canceled`). La résiliation coupe le renouvellement mais conserve l'accès jusqu'à l'échéance. Avec Stripe, les renouvellements arrivent par `invoice.paid` ; sans réception, expiration après 3 jours de grâce. En mock, `runRenewals()` (tâche horaire) renouvelle à partir de l'échéance précédente (pas de dérive).

**Demande sur-mesure** : acheteur décrit → admin chiffre (`quote`, crée/met à jour la commande `custom`) → acheteur paie → admin livre un fichier (création d'un contenu *privé* + `entitlement`) → téléchargement via lien éphémère. Le contenu livré n'est jamais visible dans le catalogue.

**Messagerie** : l'écriture passe par REST (validation, limitation de débit, persistance) ; le serveur diffuse ensuite sur WebSocket (destinataire + autres onglets de l'expéditeur + autres admins). Seul message entrant accepté en WS : l'indicateur de saisie. Un acheteur n'écrit qu'au support et ne lit que son fil.

## Sécurité

- **Liens de téléchargement** : jeton aléatoire 256 bits, stocké haché, **TTL 10 min, 3 usages**, lié à l'utilisateur (un lien partagé est inutilisable sans sa session) et **droit revérifié à chaque téléchargement** (accès révoqué ⇒ lien mort). Fichiers hors du dossier public, noms aléatoires.
- **Fichiers** : type détecté par signature binaire (pas par extension/Content-Type) ; images ré-encodées **sans EXIF/GPS** ; aperçu public flouté + filigrané, la source n'est jamais exposée (`source_path` absent de toute réponse API).
- **Auth** : scrypt, comparaison à temps constant, sessions révocables, cookie `HttpOnly; SameSite=Lax; Secure` (prod), changement de mot de passe révoque les autres sessions, limitation de débit login/inscription/demandes/messages.
- **CSRF** : en-tête `X-Requested-With` obligatoire + contrôle d'`Origin` sur toute requête mutante ; contrôle d'`Origin` sur l'upgrade WebSocket.
- **XSS** : le front construit le DOM par `createElement/textContent` (aucun `innerHTML` sur des données) ; CSP stricte (`script-src 'self'`, pas d'inline) ; JSON-LD échappé.
- **Paiement** : confirmation **uniquement par webhook signé** (HMAC-SHA256, tolérance 5 min, comparaison à temps constant), idempotent par `event.id`, montant/devise contrôlés contre la commande. Le mode `mock` est **refusé au démarrage en production**.

## Analyses

`content_events` enregistre vues (fiche), clics (carte du catalogue) et téléchargements, dédupliqués par visiteur sur 30 min ; l'admin n'est pas compté. `search_log` garde les recherches et leur nombre de résultats (les recherches à 0 résultat = demande non couverte). Les mots-clés récurrents des demandes sont calculés à la volée (stop-words FR/EN, comptage par demande distincte). Les agrégats sont par jour UTC.

## Passage à l'échelle / évolutions prévues

| Aujourd'hui | Évolution naturelle |
|---|---|
| SQLite + `node:sqlite` (expérimental Node 22) | PostgreSQL : requêtes SQL standard, `tx()` à remplacer |
| Stockage disque (`storage.js`) | S3/R2 avec URL signées (mêmes méthodes `ingest*`, `sourceFile`) |
| Limiteur de débit et hub WebSocket en mémoire | Redis (rate-limit + pub/sub) dès qu'il y a plusieurs instances |
| Tâche horaire dans le process | cron / worker dédié |
| Un seul admin « support » côté messagerie | file d'attente multi-agents |
