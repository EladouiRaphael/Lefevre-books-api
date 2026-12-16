#!/usr/bin/env bash
# Déploie l'application sur le VPS. Usage : bash deploy.sh
set -euo pipefail

URL="http://127.0.0.1:7700/categories"

erreur() {
  echo "ERREUR : $1" >&2
  exit 1
}

# Tout est dans une fonction : bash la lit en entier avant de l'exécuter,
# donc un git pull qui modifie ce fichier ne perturbe pas le déploiement en cours.
main() {
  # 1. Se placer dans le dossier du projet, d'où que le script soit lancé
  cd "$(dirname "${BASH_SOURCE[0]}")"

  # 2. Vérifier que tout est prêt
  [ -f .env ] || erreur ".env manquant. Fais : cp .env.example .env, puis remplis-le."
  [ "$(git branch --show-current)" = "main" ] || erreur "le dépôt n'est pas sur la branche main."
  [ -z "$(git status --porcelain)" ] || erreur "modifications locales non commitées (voir git status)."

  # 3. Récupérer le code, sans jamais écraser de travail local
  echo "==> Mise à jour du code"
  git pull --ff-only origin main

  # 4. Construire d'abord : si ça échoue, l'ancienne version continue de tourner
  echo "==> Construction"
  docker compose build

  # 5. Démarrer la nouvelle version
  echo "==> Démarrage"
  docker compose up -d

  # 6. Recréer Nginx pour prendre en compte default.conf
  docker compose up -d --no-deps --force-recreate nginx

  # 7. Vérifier que l'application répond (60 secondes maximum)
  echo "==> Vérification"
  for _ in $(seq 1 30); do
    if curl -fs --max-time 5 "$URL" > /dev/null; then
      # 8. Supprimer les images orphelines, jamais les volumes
      docker image prune -f
      echo "OK : version $(git rev-parse --short HEAD) en ligne."
      return 0
    fi
    sleep 2
  done

  docker compose ps
  docker compose logs --tail 50 api nginx
  erreur "l'application ne répond pas."
}

main "$@"; exit
