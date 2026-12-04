# Lecture de plaques avec Plate Recognizer

PARKO envoie la photo de plaque à la fonction Supabase `recognize-plate`, qui vérifie la session et l’accès de l’agent au parking avant d’appeler Plate Recognizer Snapshot. La fonction ne met pas l’image en base ni dans Supabase Storage ; elle la traite en mémoire et renvoie uniquement la plaque normalisée et son score. Les erreurs, les lectures ambiguës et les scores inférieurs à 0,8 déclenchent le parcours de nouvelle photo puis de saisie manuelle.

La photo reste temporairement dans le cache du téléphone ou du navigateur pour l’aperçu et les reprises. Lors d’une entrée cloud, PARKO n’envoie aucune photo de plaque ou de clé à `parko-plates` et enregistre les indicateurs photo à `false`. Les photos déjà présentes dans Storage ne sont pas supprimées par cette évolution.

La clé Plate Recognizer ne doit jamais être placée dans l’application, un fichier `EXPO_PUBLIC_*` ou le dépôt Git.

## Préparer et tester dans Supabase de test

1. Dans le tableau de bord Plate Recognizer, crée ou récupère un jeton API Snapshot.
2. Dans le projet Supabase **parko-parking-test**, ouvre **Edge Functions → Secrets** et ajoute `PLATE_RECOGNIZER_API_TOKEN` avec ce jeton. Ne réutilise pas une clé de production pour le test.
3. Depuis la racine du dépôt, déploie uniquement la fonction vers le projet de test :

   ```bash
   npx supabase functions deploy recognize-plate --project-ref ctwmoatvtiwobaobmjsl
   ```

4. Publie le site de prévisualisation relié à ce projet Supabase, puis teste une plaque lisible, une plaque floue, une image avec plusieurs plaques, une seconde prise, la saisie manuelle et l’absence d’accès au parking.
5. Dans Supabase Storage, confirme qu’une nouvelle entrée n’ajoute aucun objet dans `parko-plates`. Ne supprime pas les anciennes images sans décision de conservation distincte.

Pour le développement Supabase local, place le jeton dans `supabase/functions/.env` (ce fichier est ignoré par Git), lance la fonction localement et configure le client PARKO sur la pile locale. N’inscris jamais le jeton dans une commande conservée dans l’historique du shell.

## Après validation

La production nécessite une configuration séparée : ajoute le secret dans le projet Supabase de production, puis déploie la fonction sur le projet de production avec son propre `--project-ref`. Déploie ensuite la version Web et crée un nouveau binaire Android/iOS si la version mobile est distribuée par installation native. Ne lance pas ces étapes depuis le profil de test.

## Données transmises

La photo quitte l’appareil et transite par Supabase Edge Functions vers le service cloud Plate Recognizer. Cette intégration évite le stockage de l’image dans Supabase, mais ne signifie pas que le fournisseur externe ne la traite ou ne la conserve jamais. Avant la production, vérifie les conditions contractuelles et de conservation de Plate Recognizer applicables au compte PARKO.
