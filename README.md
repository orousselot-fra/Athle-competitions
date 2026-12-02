# Athlé Compétition 2.0

Application web mobile installable (PWA), multi-clubs et multi-coachs, pour gérer une saison d’athlétisme et les compétitions.

## Déploiement Netlify

Cette version contient une Function Netlify et utilise Netlify Blobs pour le stockage central. Un simple dépôt statique dans Netlify Drop ne suffit donc plus : Netlify doit installer la dépendance et construire la fonction.

### Option recommandée : depuis Git

1. Décompresser l’archive dans un dépôt GitHub, GitLab ou Bitbucket.
2. Dans Netlify, choisir **Add new project > Import an existing project**.
3. Sélectionner le dépôt. Le fichier `netlify.toml` configure automatiquement le dossier publié et les fonctions.
4. Déployer. Aucune variable d’environnement personnalisée n’est nécessaire.
5. Ouvrir l’URL HTTPS, puis installer la PWA depuis le téléphone.

### Option Netlify CLI

```bash
npm install
npx netlify login
npx netlify init
npx netlify deploy --build --prod
```

## Espace club et synchronisation

- Sur l’accueil, choisir **Créer un espace**.
- Définir un code club unique et un code d’accès partagé d’au moins 6 caractères. Un code long et difficile à deviner est recommandé.
- Sur les autres appareils, choisir **Rejoindre avec un code** et utiliser les mêmes codes.
- Chaque coach indique son nom afin d’identifier la dernière synchronisation.
- Les codes d’accès ne sont pas stockés en clair dans le stockage central : une empreinte `scrypt` salée est conservée.
- Les écritures utilisent une révision et un ETag. Si deux appareils modifient la même version, l’application demande de conserver la version centrale ou locale au lieu d’écraser silencieusement les données.
- En cas de coupure réseau, les changements sont gardés localement puis envoyés au retour de la connexion.

Le code d’accès est enregistré localement sur chaque appareil connecté pour permettre la synchronisation automatique. Déconnectez les appareils qui ne doivent plus accéder au club et changez de code via un nouveau club si un code a été divulgué.

## Import en masse

L’écran **Athlètes > Importer** accepte :

- un CSV séparé par point-virgule ou virgule, avec les colonnes `prenom`, `nom`, `categorie`, `sexe` ;
- un JSON contenant une liste `athletes` ;
- un JSON complet contenant `athletes`, `competitions` et `customEvents`.

Deux modes sont disponibles :

- **Ajouter et mettre à jour** : fusion par identité d’athlète et par identifiant de compétition ;
- **Remplacer** : remplace les données actuelles par le contenu du fichier.

Fichiers fournis :

- `examples/athletes-import.csv` ;
- `examples/athletes-import.json` ;
- `examples/import-complet.json`.

Catégories acceptées : `EA`, `PO`, `BE`, `MI`, `CA`, `JU`, `ES`, `SE`, `MA`. Sexe accepté : `F`, `M`, `Fille`, `Garçon`.

## Données et mode hors connexion

- Les données sont conservées localement pour fonctionner hors connexion.
- Lorsqu’un club est connecté, elles sont également enregistrées dans un store Netlify Blobs commun à tous les appareils.
- **Sauvegarder** exporte une archive JSON indépendante du stockage central.
- **Restaurer** réimporte cette sauvegarde.

## Barèmes et résultats

Les tables PO, BEF, BEM, MIF et MIM proviennent des cinq PDF fournis. Les performances des courses sont saisies en secondes (`6,48`) ou en minutes (`2:59,24`). Les sauts et lancers sont saisis en mètres (`1,73`, `15,50`).

L’écran **Résultats** permet l’export CSV compatible Excel, le partage natif, l’impression/PDF et la mise en évidence OR, ARGENT et BRONZE.
