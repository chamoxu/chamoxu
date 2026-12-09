# Chamoxu — plateforme de vente de contenu

Catalogue public filtrable, achat à l'unité, abonnement Gold, demandes sur-mesure (devis → paiement → livraison), messagerie temps réel, tableaux de bord ventes/abonnés/analyses. Thème « Midnight » (#0D0D0D, accents #7C6FFF / #6450F0).

Architecture détaillée : [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Démarrer

Prérequis : Node.js ≥ 22.13.

```bash
npm install
cp .env.example .env            # puis adaptez (ou exportez les variables)
ADMIN_EMAIL=moi@exemple.com ADMIN_PASSWORD='un-mot-de-passe-long' npm start
# → http://localhost:3000   (paiement simulé par défaut)
```

Sans `ADMIN_*` en développement, un admin `admin@example.test` est créé avec un mot de passe aléatoire affiché dans la console.

Données de démonstration (images abstraites, acheteurs, ventes, abonnés, demandes, messages) :

```bash
ADMIN_EMAIL=admin@demo.test ADMIN_PASSWORD=demo-admin-pass DATA_DIR=./data npm run seed:demo && npm start
# acheteurs : camille@demo.test … / demo-password-1
```

Tests : `npm test` (24 tests d'intégration : auth/CSRF, accès, liens éphémères, abonnements, demandes, webhook Stripe signé, WebSocket, analytics).

## Écrans

| Acheteur | Admin (`/admin`) |
|---|---|
| Catalogue filtrable (catégorie, tag, prix, accès, recherche) | **Galerie** : glisser-déposer des fichiers, réordonner, déposer une carte sur une catégorie/un tag |
| Fiche + achat / abonnement / téléchargement | **Mise en ligne** : upload, prix, SEO (aperçu Google), accès Gold/unité, statut |
| Ma bibliothèque, commandes, abonnement | **Commandes** : demandes → devis → livraison ; liste filtrable |
| Demandes sur-mesure | **Ventes & abonnés** : revenus, conversion par article, MRR, renouvellements |
| Messagerie temps réel | **Messagerie** temps réel (non lus, saisie, accusés de lecture) |
|  | **Analyse** : entonnoir, audience, catégories, recherches, mots-clés des demandes |

## Passer en production avec Stripe

1. `NODE_ENV=production`, `PAYMENT_PROVIDER=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PUBLIC_URL=https://votre-domaine`.
2. Dans Stripe, créez un endpoint webhook `https://votre-domaine/api/payments/stripe/webhook` pour : `checkout.session.completed`, `checkout.session.expired`, `invoice.paid`, `customer.subscription.updated`, `customer.subscription.deleted`.
3. Servez derrière HTTPS (reverse proxy ; `trust proxy` est activé en production), sauvegardez `DATA_DIR` (SQLite + fichiers).

## Limites connues

- **Le flux Stripe est testé avec des évènements signés simulés, pas contre l'API Stripe réelle** : faites un essai en mode test (`sk_test_…`, `stripe listen`) avant d'ouvrir au public.
- Pas de remboursement, de facturation/TVA, de vérification d'email ni de réinitialisation de mot de passe.
- Instance unique (limiteur de débit et WebSocket en mémoire) ; voir le tableau d'évolution dans l'architecture.
- Les vidéos n'ont pas d'aperçu automatique (pas de ffmpeg) : fournissez une image d'aperçu.

## Conformité — à vérifier avant l'ouverture

- **Politique du processeur de paiement** : plusieurs PSP (dont Stripe) restreignent ou interdisent le contenu « pour adultes » / à caractère fétichiste. Lisez leurs conditions d'usage pour votre cas avant de vous engager ; l'interface `server/payments/` permet d'ajouter un autre fournisseur sans toucher au métier.
- Mentions légales, CGV, droit de rétractation sur contenu numérique, RGPD (données acheteurs) et obligations fiscales de votre pays.
