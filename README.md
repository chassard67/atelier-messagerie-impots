# Atelier Messagerie impôts — extension Chrome

Outils pour l'**espace professionnel impots.gouv.fr** (cfspro), diffusés sous forme d'**extension Chrome installée en
mode développeur**, avec **mise à jour automatique des modules** sans réinstallation. Même mécanique que l'extension
Atelier MEG (coquille stable + modules publiés sur GitHub Pages).

Publication : https://atelier-messagerie-impots.chassard.org/ (GitHub Pages du dépôt, domaine personnalisé).

## Fonctionnalités

| Module | Rôle |
|---|---|
| `messagerie-scan` | **Mes services** (`/mire/accueil.do`) : bouton « 📬 Messagerie du portefeuille » → tableau de bord plein écran. Portefeuille de SIREN rangés en **groupes de sociétés** ; un seul filtre de groupes (mémorisé) pour l'affichage, les CSV et le **scan manuel**. **Tableau par dossier** : non lus (en gras), lus, total, dernier message, conversations enregistrées ; un clic déplie toutes les conversations du dossier. Recherche plein texte, vues Tous / Avec non lus / En erreur. Toutes les pages de « Mes échanges » sont lues. **Téléchargement des conversations** dans un dossier du poste choisi une fois (sous-dossier contenant le SIREN, sinon « Nom - SIREN ») : un PDF par conversation et les pièces jointes à côté ; automatique au scan pour les conversations **lues** nouvelles ou modifiées, sur demande (avec confirmation) pour les **non lues**. Bouton **Télécharger les conversations de la sélection** (dossiers cochés ; non lues seulement sur option, avec confirmation). **Voir le PDF** / pièces jointes : ouverts dans un onglet depuis ce dossier. **Export CSV** par dossier, des non lus ou de toutes les demandes. |
| `messagerie-export-pdf` | **Mes échanges** : cases à cocher, export PDF des demandes choisies (métadonnées, messages, pièces jointes fusionnées). Repris du script Tampermonkey v1.6. |
| `dossiers-liste` | Choix du dossier : toute la liste en tableau compact, recherche par nom ou SIREN, ouverture directe. |
| `siren-recherche` | Espace opale_usager : champ « Rechercher une société » qui remplit le SIREN. |
| `tva-pdf` | Déclarations de TVA : bouton « Tout télécharger ». |
| `declaration-tiers` | Espace tiers déclarant (cfspart) : téléchargement de la déclaration en JSON. |
| `jspdf`, `pdf-lib` | Bibliothèques PDF embarquées (MIT) : plus aucun chargement depuis un CDN. |
| `socle` | Versions dans la console, fenêtre « mise à jour activée », bandeau « nouvelle version de l'extension ». |

La fenêtre de l'icône affiche le résultat du dernier scan et deux boutons : **Scanner le portefeuille** et **Tableau de bord**.

## Messagerie : fonctionnement (relevé le 08/12/2026)

| Étape | Appel |
|---|---|
| Jeton anti-CSRF | `GET /mire/accueil.do` → `injectTokens("token", "…")` |
| Recherche du dossier | `GET /mire/afficherSelectionDossier.do?idth=messagerie.gaia2.messagerie&siren=…&token=…` → tuile `.fr-tile` avec lien `dossierSelect.do?…&idDossier=…` |
| Sélection + messagerie | `GET /mire/dossierSelect.do?idth=messagerie.gaia2.messagerie&idDossier=…&token=…` → répond directement « Mes échanges » (`/gaia2-zu-mapi/pages/pro/portailpro.xhtml`) |
| Lecture | Tableau `listeDemandesForm:listeDemandes` (50 lignes par page). Demande avec message non lu : classe `listeDemandeHeaderDmdWithUnreadMsg` (en gras via `gaia2.css`), sinon `listeDemandeHeaderDmdWithOutUnreadMsg`. |

Contrôles : SIREN affiché sur la page = SIREN demandé (sinon erreur, le résultat précédent est gardé) ; session expirée
détectée (arrêt du scan) ; une nouvelle tentative en cas d'erreur réseau ; pause de 0,8 s entre deux dossiers
(~1,5 s par dossier, soit environ 75 s pour 50 dossiers). Plus de 50 demandes dans un dossier : signalé, seule la 1re page est lue.

Le scan change le **dossier en cours** de la session (comme un choix de dossier à la main).

## Données

Portefeuille et résultats sont stockés dans `chrome.storage.local` **de ce poste uniquement** (clés `us:ami-portefeuille`, `us:ami-options`, `us:ami-telecharges`,
`us:ami-resultats`). Rien n'est envoyé ailleurs qu'à impots.gouv.fr ; le dépôt ne contient aucun SIREN ni donnée client.
Aucun identifiant n'est géré : il faut être connecté à l'espace professionnel avant de scanner.

## Principe de publication

```
push sur main ──► GitHub Actions (node tools/build.mjs --zip) ──► GitHub Pages
                   https://atelier-messagerie-impots.chassard.org/ : manifest.json + modules + zip
                                       │ au démarrage, toutes les 30 min, bouton « Vérifier »
                                       ▼
  Chrome : la coquille télécharge, vérifie (SHA-256), met en cache et injecte les modules
  via chrome.userScripts (contexte de la page).
```

- **Modifier un module** = éditer `scripts/xxx.js`, incrémenter `@version` + CHANGELOG, `git push`.
- **Coquille** (`extension/`) : rare ; mise à jour automatique par la tâche planifiée `extension/maj/activer-maj-auto.cmd`.
- ID de l'extension (clé fixe dans `extension/manifest.json`) : `hkboibnbjececjpaafkgmgooocjinigb`.

## Documentation

- [docs/INSTALLATION.md](docs/INSTALLATION.md) — installer l'extension
- [docs/PUBLIER.md](docs/PUBLIER.md) — faire évoluer et publier un module
