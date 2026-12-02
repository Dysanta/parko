# Sécurité et publication PARKO

## GitHub Actions

Le workflow `PARKO quality and preview` vérifie chaque pull request avec `npm run lint`, `npm run typecheck` et `npm test`. Après fusion sur `main`, il republie ce commit sur le site de prévisualisation. Son résumé garde le SHA Git, l’identifiant du run et le résultat.

Dans **Settings → Environments**, créer les environnements `preview` et `production`.

Pour `preview`, définir les variables suivantes :

- `PARKO_TEST_SUPABASE_URL` : `https://ctwmoatvtiwobaobmjsl.supabase.co`
- `PARKO_TEST_SUPABASE_PUBLISHABLE_KEY` : clé `sb_publishable_` du projet de test
- `PARKO_TEST_PARKING_ID` : UUID du parking de test
- `CLOUDFLARE_ACCOUNT_ID` : identifiant du compte Cloudflare

Ajouter `CLOUDFLARE_API_TOKEN` comme **secret** de l’environnement `preview`, avec les droits de publication Cloudflare Pages nécessaires. Le workflow ne déploie que `parko-parking-test`.

Pour `production`, saisir les variables `PARKO_PROD_SUPABASE_URL`, `PARKO_PROD_SUPABASE_PUBLISHABLE_KEY`, `PARKO_PROD_PARKING_ID` et `CLOUDFLARE_ACCOUNT_ID`, puis ajouter `CLOUDFLARE_API_TOKEN` comme secret. Le workflow de production ne démarre que par `workflow_dispatch` depuis `main`, après les trois contrôles. Configurer aussi **Required reviewers** sur l’environnement `production` pour qu’une seconde approbation précède le déploiement.

La prévisualisation est le premier niveau de publication. Après validation fonctionnelle du site et de la base de test, une personne autorisée doit lancer manuellement **PARKO manual production release**. Pour revenir en arrière, ouvrir Cloudflare Pages → `parko-parking` → **Deployments**, choisir le dernier déploiement réussi et le réactiver. Consigner le SHA et le run GitHub associés.

## Configuration et clés

`.env.parko-preview.local` est ignoré par Git. Sa valeur `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` a été remplacée par un texte d’attente, car le fichier contenait une clé `sb_secret_`. Avant un export local, remplacer ce texte par la clé **publiable** du projet de test. Le script refuse les mauvaises références, les clés secrètes et le projet de production. L’export Cloudflare prévisualisation resserre `connect-src` et `img-src` sur l’origine Supabase de test.

La recherche locale n’a pas trouvé de `sb_secret_` dans les fichiers texte suivis par Git ni dans les commits consultés. En revanche, l’APK local `Parko-1.0.4-build-8.apk` contient une clé secrète associée à la référence Supabase de **production**. L’APK est ignoré par Git et ses permissions locales ont été réduites. Ne pas le redistribuer. Sa révocation n’a pas été faite ici, car cela toucherait la production, exclue de cette mise en œuvre ; prévoir une rotation contrôlée de cette clé et vérifier les autres builds distribués.

## Sessions mobiles

Sur Android et iOS, la session Supabase est maintenant stockée dans Expo SecureStore, via les mécanismes système Android Keystore et Apple Keychain. Les valeurs sont fragmentées pour limiter la taille de chaque entrée ; les erreurs de stockage empêchent une connexion native silencieuse. Au premier démarrage après mise à jour, une session existante dans AsyncStorage est migrée vers SecureStore. Une réinstallation déclenche une nouvelle connexion, y compris sur iOS où le Keychain peut normalement survivre à la désinstallation. Le Web garde son comportement actuel en mémoire.

L’inactivité d’une heure ferme la session **sur cet appareil** avec `signOut({ scope: 'local' })`. PARKO distingue maintenant une suppression locale réussie d’une révocation serveur non confirmée ; cela ne révoque pas les autres appareils. Les durées de session hébergées doivent encore être contrôlées dans Supabase Dashboard → Authentication → Settings ; cette configuration en ligne n’a pas été lue ni modifiée. Vérifier le retour au premier plan, la veille, la perte réseau et la déconnexion sur de vrais appareils Android et iOS avant de distribuer un build.

L’installation de SecureStore nécessite un nouveau build natif. `app.json` conserve les identifiants d’application actuels (`com.anonymous.parkoparking`) afin de ne pas changer l’identité des installations existantes.

## Sauvegardes et restauration

Le dépôt contient un script de sauvegarde et un script Windows de planification, ainsi qu’un guide de restauration dans [sauvegarde-et-restauration.md](./sauvegarde-et-restauration.md). Leur présence dans Git ne prouve ni l’existence de la tâche planifiée sur le poste, ni la réussite de ses dernières exécutions. Cette vérification et un essai complet de restauration dans un projet Supabase de test restent à faire par une personne disposant des accès de sauvegarde. La restauration doit vérifier séparément la base et les photos, puis comparer quelques fiches, bons, prestations et images.

## Contrôles mobiles

`npm run test` vérifie l’adaptateur SecureStore avec un stockage simulé, pas avec le Keychain ou le Keystore réels. Avant diffusion, produire une build de prévisualisation depuis un commit contrôlé et vérifier la connexion, le MFA, le renouvellement de session, la déconnexion, la réinstallation et la reprise après veille sur les appareils disponibles. Une build iOS de distribution interne nécessite aussi les certificats et appareils configurés dans EAS.
