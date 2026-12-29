# Dentapoche PC

Consulte ton dossier Dentapoche dans le navigateur. Local, lecture seule, sans dépendance (Node 22.2+).

    npm start      # puis http://localhost:4780
    npm test       # tests contre un faux serveur

## Clé de l'application

Les requêtes sont signées avec un identifiant et une clé intégrés à l'app mobile. Ils appartiennent à l'éditeur
et ne sont pas fournis ici. L'outil les lit dans `cle-app.json` : `{ "id": "…", "key": "…" }`.

## À savoir

- « Tout télécharger » crée un ZIP de toute la famille : documents, photos, et rendez-vous/paiements/notifications en CSV.
  Il n'est pas chiffré : à ranger en lieu sûr.
- Le serveur n'écoute que sur ce PC. Le mot de passe est envoyé en HTTPS au cabinet et n'est jamais enregistré.
- La session reste en mémoire : arrêter le programme déconnecte. Seul le code du cabinet est mémorisé (navigateur).
- Projet personnel, sans lien avec Orthalis / Groupe Orqual. Basé sur l'app 5.11.10 ; une mise à jour de l'API peut le casser.
- Le serveur du cabinet exige un jeton de notifications : l'outil en envoie un faux. Si le téléphone ne reçoit
  plus de notifications, ouvrir l'accueil de l'app mobile, qui renvoie le vrai jeton (effet non vérifié).

## Licence

[MIT](LICENSE), pour le code de ce dépôt uniquement.
