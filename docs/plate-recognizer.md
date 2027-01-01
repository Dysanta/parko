# Lecture des photos d’entrée dans Parko

## Utilisation

| Photo | Conseil de prise de vue | Traitement |
| --- | --- | --- |
| Plaque | Une plaque de face, lisible et sans reflet | Supabase puis Plate Recognizer |
| Numéro de clé | Centrer uniquement le numéro, avec une marge autour des chiffres | Lecture de texte sur l’appareil |
| Véhicule entier | Un seul véhicule de trois quarts | Supabase puis Plate Recognizer avec l’option MMC |
| Logo | Un emblème centré, vu de face et occupant presque tout le carré | Comparaison des contours sur l’appareil puis recherche du nom inscrit si nécessaire |
| Texte du badge | Centrer le modèle ou la marque, sans reflets | Lecture sur l’appareil et rapprochement avec le catalogue embarqué |

Sur le Web, le cadre orange correspond à la zone de lecture initiale des clés, logos et badges. Sur Android et iOS, centrer le sujet dans l’appareil photo système. Parko effectue ensuite un recadrage central. Pour les clés et les inscriptions, une seconde lecture utilise l’image complète si la première ne fournit aucun résultat utilisable. Une dernière tentative sur les chiffres contrastés peut proposer une clé à confirmer. La lecture repose sur ML Kit sur Android, Vision sur iOS et Tesseract.js dans le navigateur. Le navigateur doit pouvoir charger le moteur et ses données depuis jsDelivr.

Le logo ne renseigne que la marque. Pour ajouter un modèle, photographier ensuite le texte du badge. Par exemple, après avoir choisi Peugeot, la lecture de « 208 » complète le modèle. Sans marque connue, plusieurs correspondances peuvent être proposées. En cas de conflit, choisir la proposition ou conserver la saisie. Vérifier les zéros initiaux et les caractères proches comme O et 0. Une reprise de clé illisible demande de confirmer la valeur précédente ou de la corriger.

## Où passent les données

- Les photos des clés, des logos et des badges restent sur l’appareil. Elles ne sont pas envoyées à la fonction Supabase.
- Les photos de plaques et de véhicules circulent en mémoire via la fonction `recognize-plate`. La fonction contrôle la session, le rôle et l’accès au parking avant d’appeler le fournisseur. Elle ne crée ni enregistrement photo ni objet Storage.
- Les nouveaux séjours ont des champs photo vides dans le registre local et des indicateurs photo à `false` dans Supabase. Les données historiques restent inchangées.
- Une fois la lecture terminée, Parko libère la référence Web et tente de supprimer les fichiers de cache mobiles. Une erreur récupérable peut laisser la photo disponible pour réessayer jusqu’au remplacement, au retrait ou à la fermeture de la fiche. Une interruption brutale peut laisser des fichiers dans le cache du système. Android enregistre temporairement les champs du brouillon et les références de cache pour reprendre après la caméra.
- Vérifier séparément les conditions de traitement et de conservation de Plate Recognizer pour les photos envoyées au service. Le jeton du fournisseur reste dans les secrets de la fonction.

## Préparer la prévisualisation

1. Dans [Supabase de test](https://supabase.com/dashboard/project/ctwmoatvtiwobaobmjsl/functions), ouvrir **Edge Functions → Secrets** et vérifier la présence de `PLATE_RECOGNIZER_API_TOKEN`. Utiliser un jeton de test. Ne jamais placer de secret dans une variable `EXPO_PUBLIC_*` ni dans Git.
2. Vérifier l’option **MMC** du compte Snapshot associé au jeton. La [documentation Plate Recognizer](https://guides.platerecognizer.com/docs/snapshot/faq/) décrit son activation. Le paramètre `mmc=true` sollicite cette option. Le [mode véhicule](https://api.platerecognizer.com/v1/api-reference/) demande aussi les véhicules sans plaque visible. Si le fournisseur ne fournit aucune marque, utiliser le logo puis le texte du modèle.
3. Utiliser un compte Supabase autorisé sur le projet de test. Pour le CLI 3.8.0, le jeton de gestion doit disposer de `edge_functions_read` et `edge_functions_write` sur la cible. En cas de 403, vérifier la portée du jeton et le projet autorisé. Si le jeton a changé, actualiser la connexion locale avec `npx supabase@3.8.0 login` ou la variable secrète `SUPABASE_ACCESS_TOKEN` de l’environnement.
4. À la racine de Parko, vérifier puis déployer uniquement la fonction de test. Les commandes ciblent explicitement le projet afin de ne pas dépendre du lien Supabase local.

```bash
npm run lint
npm run typecheck
npm test
npm run export:web:preview
npx supabase@3.8.0 functions list --remote=ctwmoatvtiwobaobmjsl
npx supabase@3.8.0 functions deploy recognize-plate --use-api --remote=ctwmoatvtiwobaobmjsl
npx supabase@3.8.0 functions list --remote=ctwmoatvtiwobaobmjsl
```

Aucune migration SQL n’est nécessaire pour ces changements. Garder la vérification JWT active. Le workflow **PARKO quality and preview** publie le site de test après envoi du commit sur `main`. Vérifier le commit dans le résumé GitHub Actions puis ouvrir [Parko de test](https://parko-parking-test.pages.dev/). Le déploiement du site et celui de la fonction sont indépendants.

Pour les applications natives, vérifier que l’environnement EAS `preview` cible le projet de test puis construire les applications de test sur des appareils enregistrés.

```bash
npx eas-cli@latest build --profile preview --platform all
```

## Vérification sur le terrain

Effectuer les mêmes essais dans Chrome, Safari, l’application Android et l’application iOS. Tester avec un compte agent du parking de test. Ne pas inscrire de plaque, de nom, d’image ou de jeton dans les journaux de tests.

| Essai | Résultat à vérifier |
| --- | --- |
| Clé 007, étiquette N° 02, clé alphanumérique et plusieurs lignes | Valeur exacte, y compris les zéros, ou proposition à vérifier |
| Deux numéros, reflet, bougé, numéro hors centre | Aucune validation silencieuse d’une lecture incertaine |
| Remplacer 007 par 276 ou par une photo illisible | Choix explicite ou correction avant de continuer |
| Logo seul, puis inscription, puis nouvelle photo du même logo | Modèle conservé, marque cohérente |
| Véhicule sans plaque visible, deux voitures ou option MMC absente | Réponse exploitable ou indication pour cadrer à nouveau et utiliser les parcours locaux |
| Retour caméra après interruption Android, annulation et réseau coupé | Aucune perte de modèle, saisie manuelle disponible, nouvelle tentative possible |
| Enregistrement puis consultation d’un séjour | Champs attendus et aucun nouveau fichier dans le bucket `parko-plates` |
| Compte sans accès au parking | Demande de lecture refusée avant transmission au fournisseur |

Dans **Mon profil → Statistiques de lecture des photos**, consulter les totaux en mémoire sur l’appareil depuis l’ouverture de l’application. Les préremplissages comptent les lectures automatiques. Pour estimer leur exactitude, comparer chaque résultat à la valeur réelle avant correction. Relever par support le nombre de lectures exactes, de propositions, d’erreurs et le temps de réponse. Les objectifs de 98 % pour les clés, 95 % pour les marques, 90 % pour les modèles et de moins de trois secondes demandent une mesure sur des photos représentatives.

Dans **Supabase → Edge Functions → recognize-plate → Logs**, les événements applicatifs `recognition` indiquent la tâche, le motif, le statut du fournisseur et la durée en millisecondes. Un statut HTTP 200 peut correspondre à une lecture incertaine. Aucun texte reconnu et aucune photo ne figurent dans ces événements.

| Motif | Action |
| --- | --- |
| `provider-access` | Vérifier le jeton Snapshot et les permissions du fournisseur |
| `model-unavailable` | Vérifier l’option MMC et le format renvoyé par le service |
| `rate-limit` | Vérifier le quota et patienter |
| `no-vehicle` ou `ambiguous` | Cadrer un seul véhicule |
| `low-confidence` | Confirmer une proposition ou refaire la photo |
| `timeout`, `connection` ou `provider-error` | Vérifier le réseau et la disponibilité du service |

Le seuil par défaut est de 0,8. `VEHICLE_MIN_CONFIDENCE` ajuste uniquement le seuil du véhicule dans l’environnement de la fonction, après évaluation sur des photos réelles. Un écart inférieur à 0,1 entre les deux meilleures prédictions nécessite une vérification. Le seuil des plaques reste fixé à 0,8.

## Publication après validation

Vérifier le jeton Snapshot de production et les droits du CLI sur le projet de production. Relever la version de la fonction et le commit précédents pour pouvoir les redéployer si nécessaire.

```bash
npx supabase@3.8.0 functions list --remote=rrqtqtkhmazncjzcjovp
npx supabase@3.8.0 functions deploy recognize-plate --use-api --remote=rrqtqtkhmazncjzcjovp
npx supabase@3.8.0 functions list --remote=rrqtqtkhmazncjzcjovp
```

Dans GitHub Actions, lancer **PARKO manual production release** sur le commit validé de `main`. Vérifier le résumé et [le site de production](https://parko-parking.pages.dev/). Pour les applications natives, vérifier les variables de l’environnement EAS `production`, puis lancer `npx eas-cli@latest build --profile production --platform all`. Distribuer les binaires après contrôle. En cas de régression, republier le dernier commit validé et la version correspondante de la fonction.

## Signatures des logos

`vehicleLogos.json` contient 35 signatures de contours pour 31 marques, dont quatre anciennes variantes. Elles sont calculées depuis [Simple Icons 14.15.0](https://www.npmjs.com/package/simple-icons/v/14.15.0) et [Simple Icons 3.13.0](https://www.npmjs.com/package/simple-icons/v/3.13.0). Les marques appartiennent à leurs titulaires respectifs. Le script de génération lit les SVG de ces archives et utilise `rsvg-convert`. Pour régénérer les signatures depuis deux archives extraites dans des dossiers distincts, lancer `node scripts/generate-logo-signatures.mjs chemin/14.15.0/package chemin/3.13.0/package`. Les données de référence ne contiennent aucune photo du parking.
