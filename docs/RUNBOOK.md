# RunBook : API Books (Maison Lefèvre)

- **Dépôt** : https://github.com/EladouiRaphael/Lefevre-books-api
- **API en ligne** : http://141.95.126.70:8135/categories
- **VM** : vm-35, Ubuntu 24.04 LTS, IP interne 10.10.10.135
- **Trajet d'une requête** : Internet :8135 → VM :80 (Nginx de l'hôte) → 127.0.0.1:7700 (Nginx Docker) → API :3000 → PostgreSQL

Aucun mot de passe ni clé privée ne doit figurer dans ce document.

---

# Phase 1 : prise en main et sécurisation du VPS

## 1. Connexion et mise à jour

```bash
ssh -p 2235 ubuntu@141.95.126.70
sudo apt update && sudo apt upgrade -y
sudo reboot
```

Vérification : l'accueil affiche 0 mise à jour et plus « System restart required ».
Ne pas lancer `do-release-upgrade` (changement de version majeure).

## 2. Accès par clé SSH

Depuis le poste local :

```bash
ssh-copy-id -i ~/.ssh/id_ed25519.pub -p 2235 ubuntu@141.95.126.70
```

Vérification : la connexion ne demande plus le mot de passe de la VM.

> **Principe.** L'authentification repose sur une paire de clés asymétriques : le client signe un échange avec sa clé privée et le serveur vérifie la signature avec la clé publique. Contrairement à un mot de passe, le secret ne transite jamais sur le réseau, ce qui rend la force brute inopérante.

## 3. Désactivation du mot de passe et de root

Garder une session ouverte pendant la manipulation. Sur la VM :

```bash
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n' | sudo tee /etc/ssh/sshd_config.d/00-hardening.conf
sudo sshd -t && sudo systemctl restart ssh
```

Vérification, depuis le poste local :

```bash
ssh -p 2235 -o PubkeyAuthentication=no ubuntu@141.95.126.70
```

Résultat attendu : `Permission denied (publickey)`.

Retour arrière : `sudo rm /etc/ssh/sshd_config.d/00-hardening.conf && sudo systemctl restart ssh`

> **Ordre de priorité.** OpenSSH retient la première valeur lue pour chaque directive. Le préfixe `00-` garantit que ce fichier prime sur les autres fichiers du dossier, notamment `50-cloud-init.conf` s'il est présent. La configuration effective se contrôle avec `sudo sshd -T`.

> **Interprétation du test.** `Permission denied (publickey)` est émis à l'étape d'authentification et valide la configuration. `Connection refused` survient au niveau TCP, avant toute authentification, et ne permet donc aucune conclusion. Le test doit être exécuté depuis le poste local, et non depuis la VM.

## 4. Pare-feu

```bash
sudo ufw allow 22/tcp
sudo ufw enable
sudo ufw status verbose
```

> **Redirection de port.** Le port public 2235 est redirigé par l'hyperviseur vers le port 22 de la VM. Le pare-feu filtre le trafic après cette redirection : la règle porte donc sur le port 22. Modifier le port SSH de la VM romprait la redirection et couperait l'accès. La règle SSH doit être créée avant l'activation du pare-feu.

## 5. fail2ban

```bash
sudo apt install -y fail2ban
printf '[sshd]\nenabled = true\nmaxretry = 5\nfindtime = 10m\nbantime = 1h\n' | sudo tee /etc/fail2ban/jail.local
sudo systemctl restart fail2ban
```

- Règle : 5 échecs en 10 minutes = IP bannie 1 heure
- Vérification : `sudo fail2ban-client status sshd`
- Débannir : `sudo fail2ban-client set sshd unbanip <IP>`

> **Prérequis.** Le bannissement n'est pertinent que si la VM voit l'adresse réelle des clients. Si l'hyperviseur substituait la sienne, un seul bannissement bloquerait l'ensemble des accès. Ce point a été contrôlé dans `/var/log/auth.log` avant activation. L'authentification par mot de passe étant désactivée, fail2ban joue ici un rôle de défense en profondeur.

## 6. Docker

Installation depuis le dépôt officiel (https://docs.docker.com/engine/install/ubuntu/) :

```bash
sudo apt install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker ubuntu
```

Se déconnecter puis se reconnecter. Vérification : `docker ps` fonctionne sans sudo.
Versions installées : Docker 29.10.2, Compose 5.8.1.

> **Interaction avec ufw.** Docker gère ses propres règles iptables : un port publié sur `0.0.0.0` reste joignable même si ufw le bloque. La protection repose donc sur la liaison à l'interface de bouclage (`127.0.0.1:`) dans `docker-compose.yml`, et non sur le pare-feu.

> **Privilèges.** L'appartenance au groupe `docker` équivaut en pratique à un accès root, puisqu'elle permet de monter le système de fichiers de l'hôte dans un conteneur. Ce compromis est accepté ici pour permettre le déploiement automatisé sans `sudo`.

## 7. Swap (2 Go)

À lancer une seule fois :

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

Vérification : `free -h`

> **Justification.** La VM dispose de 1,9 Go de mémoire. La construction de l'image peut provoquer un pic de consommation et l'arrêt du processus par le noyau (OOM killer). Le swap absorbe ce pic, mais ne remplace pas un dimensionnement adapté en cas de charge soutenue.

---

# Phase 2 : déploiement de l'application

## 1. Récupérer le code

```bash
mkdir -p ~/apps && cd ~/apps
git clone https://github.com/EladouiRaphael/Lefevre-books-api.git
cd Lefevre-books-api
```

## 2. Créer le fichier .env

À lancer une seule fois :

```bash
cat > .env <<EOF
DB_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
SEED_ADMIN_PASSWORD=$(openssl rand -hex 16)
SEED_USER_PASSWORD=$(openssl rand -hex 16)
EOF
chmod 600 .env
```

> **Gestion des secrets.** Le fichier est exclu du dépôt par `.gitignore` : un secret commité reste accessible dans l'historique même après suppression du fichier, et doit être considéré comme compromis. Docker Compose transmet ces valeurs au conteneur sous forme de variables d'environnement.

> **Contrainte sur DB_PASSWORD.** PostgreSQL ne lit cette variable qu'à l'initialisation du volume. La modifier ensuite dans le `.env` ne change pas le mot de passe en base et provoque un échec de connexion de l'API.

## 3. Démarrer et vérifier

```bash
docker compose up -d --build
docker compose ps
docker compose logs api
curl -i http://127.0.0.1:7700/auth
```

Résultat attendu : 4 conteneurs `Up`, « API démarrée » dans les logs, code 200 sur /auth.

> **Idempotence.** Les migrations et le seed sont rejoués à chaque démarrage de l'API. Le seed teste l'existence de chaque enregistrement avant insertion : un redémarrage ne crée aucun doublon. Cette propriété est indispensable au déploiement automatisé.

## 4. Exposer l'API avec le Nginx de l'hôte

```bash
sudo apt install -y nginx
sudo tee /etc/nginx/sites-available/default > /dev/null <<'EOF'
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    server_tokens off;

    location / {
        proxy_pass http://127.0.0.1:7700;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
EOF
sudo nginx -t && sudo systemctl restart nginx
sudo ufw allow 80/tcp
```

> **Configuration valide et configuration active.** `nginx -t` contrôle la syntaxe des fichiers, pas la configuration chargée par le processus. Lors de la mise en place, une erreur 404 persistait malgré un test valide. La présence de la version dans l'en-tête `Server`, pourtant masquée par `server_tokens off`, a montré que l'ancienne configuration était encore servie. Un redémarrage du service a corrigé l'écart.

## 5. Contrôles après déploiement

| Test | Résultat attendu |
| --- | --- |
| GET /categories | 200, liste des catégories |
| GET /books sans jeton | 401 |
| GET /books avec un jeton utilisateur | 200 |
| POST /books avec un jeton utilisateur | 403 |

> **Lecture des codes.** 401 signale une authentification absente ou invalide, 403 une identité reconnue mais dépourvue des droits requis. Ces deux cas valident séparément l'authentification et le contrôle d'accès.

## 6. Consulter la base (Adminer)

Depuis le poste local, ouvrir un tunnel :

```bash
ssh -L 8080:127.0.0.1:8080 -p 2235 ubuntu@141.95.126.70
```

Puis http://localhost:8080 : système PostgreSQL, serveur `db`, utilisateur `postgres`, base `app`, mot de passe `DB_PASSWORD` du .env.

> **Choix d'architecture.** Une interface d'administration de base de données n'a pas à être exposée publiquement. Le tunnel chiffre les échanges et subordonne l'accès à l'authentification SSH.

## 7. Limite connue

L'API est servie en HTTP : identifiants et jetons JWT circulent en clair. Un jeton intercepté reste utilisable jusqu'à son expiration (1 heure). La mise en place de HTTPS est un prérequis à toute utilisation réelle.

---

# Phase 3 : déploiement automatique

## 1. Fonctionnement

Un push sur `main` lance `.github/workflows/deploy.yml`, qui se connecte en SSH à la VM et exécute `deploy.sh`. Lancement manuel possible : Actions → deploy → Run workflow.

`deploy.sh` :
1. vérifie le .env, la branche main et l'absence de modification locale ;
2. récupère le code (`git pull --ff-only`) ;
3. construit l'image avant de remplacer les conteneurs ;
4. redémarre l'application et recrée Nginx ;
5. vérifie que /categories répond, sinon affiche les logs et échoue ;
6. supprime les images orphelines, jamais les volumes.

Ne jamais modifier le code directement sur la VM : le script refuserait de se lancer.

> **Continuité de service.** La construction précède le remplacement des conteneurs : si elle échoue, le script s'interrompt et la version précédente reste en ligne. Test de validation : introduire une erreur dans le Dockerfile ; le job doit échouer et l'API rester disponible.

> **Limite.** Le script ne prévoit pas de retour arrière automatique. Une image qui se construit correctement mais échoue au démarrage remplace la version précédente : le contrôle de santé le détecte et fait échouer le job, mais la correction reste manuelle (voir §5).

> **Recréation de Nginx.** `default.conf` est monté en volume. Docker Compose ne détecte pas la modification de son contenu, d'où la recréation systématique du conteneur.

## 2. Publier une modification

```bash
git switch dev
# modifier, puis :
git add <fichiers> && git commit -m "message" && git push
git switch main && git merge dev && git push
```

## 3. Clé SSH réservée à GitHub

```bash
ssh-keygen -t ed25519 -f ~/.ssh/lefevre_deploy -N "" -C "github-actions-lefevre"
cat ~/.ssh/lefevre_deploy.pub | ssh -p 2235 ubuntu@141.95.126.70 'cat >> ~/.ssh/authorized_keys'
```

Pour la révoquer : supprimer sa ligne dans `~/.ssh/authorized_keys` sur la VM.

> **Séparation des accès.** Une clé dédiée peut être révoquée sans affecter l'accès des administrateurs. L'absence de passphrase est imposée par l'exécution non interactive : la confidentialité repose entièrement sur les secrets GitHub. Axe d'amélioration : restreindre cette clé à la seule exécution de `deploy.sh`, car elle ouvre aujourd'hui une session complète.

## 4. Secrets GitHub (Settings → Secrets and variables → Actions)

| Secret | Contenu |
| --- | --- |
| SSH_HOST | adresse du VPS |
| SSH_PORT | port SSH public |
| SSH_USER | utilisateur SSH |
| SSH_PRIVATE_KEY | clé privée lefevre_deploy |
| SSH_KNOWN_HOSTS | identité ecdsa de la VM |
| APP_DIR | /home/ubuntu/apps/Lefevre-books-api |

Obtenir SSH_KNOWN_HOSTS : `ssh-keyscan -p 2235 -t ecdsa 141.95.126.70`
Comparer ensuite l'empreinte avec celle de la VM : `ssh-keygen -lf /etc/ssh/ssh_host_ecdsa_key.pub`

> **Vérification de l'hôte.** Un serveur SSH présente plusieurs clés d'hôte (rsa, ecdsa, ed25519), et le type utilisé est négocié à la connexion. Le premier déploiement a échoué (`host key fingerprint mismatch`) car l'empreinte enregistrée était celle de la clé ed25519 ; l'enregistrement de la clé ecdsa a résolu l'incident. Supprimer ce contrôle aurait masqué l'erreur en exposant le déploiement à une attaque de type homme du milieu.

## 5. Revenir à la version précédente

```bash
git switch dev
git revert --no-edit HEAD
git push
git switch main && git merge dev && git push
```

> **Choix de `git revert`.** La commande crée un commit inverse sans réécrire l'historique, contrairement à `git reset` suivi d'un push forcé. La traçabilité est conservée et le `git pull --ff-only` exécuté sur la VM reste possible. Les migrations de base de données ne sont pas annulées par cette opération.

---

# Dépannage

| Problème | Solution |
| --- | --- |
| Page 404 « nginx/1.24.0 (Ubuntu) » | Ancienne configuration active : `sudo systemctl restart nginx` |
| 404 sur `/` | Normal, l'API n'a pas de page d'accueil : tester /categories |
| L'API ne répond pas | `docker compose ps` puis `docker compose logs api nginx` |
| `host key fingerprint mismatch` dans Actions | Mettre la clé ecdsa du serveur dans SSH_KNOWN_HOSTS |
| « modifications locales non commitées » | `git status` sur la VM, puis annuler la modification |
| Construction en échec | Le job est rouge et l'ancienne version reste en ligne : corriger et repousser |

# Commandes utiles (dans ~/apps/Lefevre-books-api)

| Action | Commande |
| --- | --- |
| État des conteneurs | `docker compose ps` |
| Logs de l'API | `docker compose logs -f api` |
| Arrêter sans perdre les données | `docker compose stop` |
| Redémarrer | `docker compose up -d` |

**Ne jamais lancer `docker compose down -v`** : cela supprime la base de données.