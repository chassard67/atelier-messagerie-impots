# Installer l'extension Atelier Messagerie impôts

Durée : 3 minutes. Chrome à jour (version 120 minimum).

## 1. Télécharger

1. Télécharger **atelier-messagerie-impots-extension.zip** depuis https://atelier-messagerie-impots.chassard.org/
2. Créer le dossier `Documents\AtelierMessagerie\extension` et y **extraire** le zip.
   Garder toujours ce même dossier : les mises à jour de l'extension s'y feront.

## 2. Installer dans Chrome

1. Ouvrir `chrome://extensions`.
2. Activer **Mode développeur** (en haut à droite).
3. **Charger l'extension non empaquetée** → choisir `Documents\AtelierMessagerie\extension`.
4. Sur la carte « Atelier Messagerie impôts » → **Détails** → activer **Autoriser les scripts utilisateur**
   *(indispensable : sans ça, aucun module ne s'exécute)*.
5. Icône puzzle 🧩 → **épingler** Atelier Messagerie impôts.
6. **Mise à jour automatique (une seule fois)** : dans `Documents\AtelierMessagerie\extension\maj`, double-cliquer
   **`activer-maj-auto.cmd`**. Une tâche planifiée Windows (sans droits administrateur) vérifie toutes les 2 heures et à
   chaque ouverture de session ; l'extension se recharge ensuite d'elle-même. Journal : `maj\maj.log`.
   (`desactiver-maj-auto.cmd` pour arrêter.)

## 3. Utiliser

1. Se connecter à l'espace professionnel impots.gouv.fr.
2. **Mes services** → bouton **« 📬 Messagerie du portefeuille »** (en bas à droite), ou icône de l'extension → **Tableau de bord**.
3. Première fois : **Portefeuille** → coller les SIREN (une colonne Excel suffit) → **Ajouter**.
4. **Scanner le portefeuille** : les dossiers avec message non lu s'affichent, avec un bouton **Ouvrir la messagerie**.
5. **CSV des non lus** pour le suivi ; l'export PDF reste disponible dans « Mes échanges » (bouton 📄 Exporter PDF).

| Pastille sur l'icône | Signification |
|---|---|
| *(aucune)* | Tout fonctionne. |
| **!** rouge | « Autoriser les scripts utilisateur » n'est pas activé (étape 2.4). |
| **?** orange | Modules non téléchargés (réseau / VPN) — « Vérifier les mises à jour ». |
| **EXT** orange | Nouvelle version de l'extension requise : retélécharger le zip, l'extraire par-dessus, ↻ dans chrome://extensions. |

## Mises à jour

- **Modules (fonctionnalités)** : automatiques, sans rien faire (démarrage de Chrome, toutes les 30 min, ouverture d'impots.gouv).
- **Extension elle-même** : automatique si l'étape 2.6 a été faite. Sinon, quand impots.gouv affiche « Nouvelle version de
  l'extension » : télécharger le zip, l'extraire par-dessus `Documents\AtelierMessagerie\extension` — l'extension se recharge seule
  (plus besoin de ↻ dans chrome://extensions).
