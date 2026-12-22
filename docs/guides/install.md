# Installing the Cloudy server

Cloudy is one container: the server, the web app, its own PostgreSQL 17 database and LibreOffice for office previews.
This guide covers the install, HTTPS behind a reverse proxy, the settings, and moving your files to another disk.

- [What you need](#what-you-need)
- [Install](#install)
- [Behind a reverse proxy (HTTPS)](#behind-a-reverse-proxy-https)
- [Settings](#settings)
- [Docker secrets](#docker-secrets)
- [Storing files on NFS or another disk](#storing-files-on-nfs-or-another-disk)
- [Updating](#updating)
- [Moving to the short compose and .env files (server 1.17)](#moving-to-the-short-compose-and-env-files-server-117)

Backups have their own guide: [Backup, restore and going back a version](backup.md).

## What you need

Docker with the Compose plugin, on a 64-bit Intel/AMD or ARM machine. The image is built for `linux/amd64` and
`linux/arm64`. It is about 1.3 GB, mostly LibreOffice for the document previews.

## Install

```sh
# 1. Get the two files
mkdir cloudy && cd cloudy
curl -fsSLO https://raw.githubusercontent.com/Fahed-Alhammadi/Cloudy/main/docker-compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/Fahed-Alhammadi/Cloudy/main/.env.example

# 2. Choose the admin password
nano .env

# 3. Start
docker compose up -d
```

Open `http://localhost:8080` (or `http://YOUR_SERVER:8080`) and sign in with `CLOUDY_ADMIN_USERNAME` and
`CLOUDY_ADMIN_PASSWORD` from `.env`.

The two files are all you edit:

- **[`.env`](../../.env.example)**: who Cloudy runs as (`PUID`/`PGID`, the owner of the files it writes) and the first
  administrator. The optional settings below them are commented out, one line each.
- **[`docker-compose.yml`](../../docker-compose.yml)**: the port, and where your files and the database live. The lines you
  might change have a comment. By default both are Docker volumes; a host folder works too, for example
  `/mnt/cloudy:/data`.

Days in the trash, versions kept per file and how long a sign-in lasts are under *Administration → Settings* in the web
app, and apply at once.

The admin account is created on the first start only; change its password later under *Settings → Security*.
*Administration* is in the left sidebar (administrators only). If you leave `CLOUDY_ADMIN_PASSWORD` empty or keep the
example, a random password is made on the first start. Read it with `docker logs cloudy | grep "admin password"`.

The container starts as root only to give its folders to `PUID:PGID`. It then runs everything as that user with no
capabilities left (`cap_drop: [ALL]`, `no-new-privileges`). Changing `PUID` later on an existing install needs one
manual step; the log names the command.

### Just trying it out

One command, no files needed:

```sh
docker run -d --name cloudy -p 8080:8080 \
  -v cloudy-data:/data -v cloudy-db:/var/lib/cloudy/db \
  ghcr.io/fahed-alhammadi/cloudy:latest
docker logs cloudy | grep "admin password"
```

The image contains Cloudy and its own PostgreSQL 17. The database is reachable only inside the container (no network
port, no password to manage). Set `DATABASE_URL` to use an external PostgreSQL instead.

### Building from source

For development or your own changes, from a clone of this repository:

```sh
cp .env.example .env    # then set the admin password
docker compose -f deploy/docker-compose.yml up -d --build
```

Both compose files use the same project name and volumes, so switching between them keeps your data.

## Behind a reverse proxy (HTTPS)

Cloudy serves plain HTTP on port 8080. Put it behind your reverse proxy for HTTPS, and set `TRUST_PROXY` in `.env` to the
proxy's address or range, for example `TRUST_PROXY=172.16.0.0/12` for a proxy in another container or on the Docker
host. Use the narrowest range that holds your proxy.

Cloudy then reads the visitor's address and HTTPS from the forwarded headers, but only on connections from those
addresses. `TRUST_PROXY=true` (the old setting) believes those headers from any client, so use it only when nothing but
the proxy can reach the port. Either way, do not publish the port to the internet. The proxy must:

- forward `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`;
- allow unlimited request bodies and long timeouts (uploads arrive in 8 MB chunks; downloads stream).

If the proxy runs on the same host, publish the port only there: `"127.0.0.1:8080:8080"` in `docker-compose.yml`.

**nginx:**

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    client_max_body_size 0;
    proxy_request_buffering off;
    proxy_buffering off;
    proxy_read_timeout 3600s;
}
```

**Caddy** needs no more than this (it forwards the three headers, streams uploads and downloads and has no size limit by
default):

```caddy
cloud.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

**Traefik**, as labels on the `cloudy` service (the entry point and certificate resolver names are your own):

```yaml
    labels:
      - traefik.enable=true
      - traefik.http.routers.cloudy.rule=Host(`cloud.example.com`)
      - traefik.http.routers.cloudy.entrypoints=websecure
      - traefik.http.routers.cloudy.tls.certresolver=letsencrypt
      - traefik.http.services.cloudy.loadbalancer.server.port=8080
```

With any of them, `TRUST_PROXY` is the address Cloudy sees the proxy come from: for a proxy on the Docker host or in
another container that is the Docker network (for example `TRUST_PROXY=172.16.0.0/12`).

Passkeys and the phone apps' passkey sign-in need HTTPS and a server name (not an IP address). If your proxy does not
forward the original `Host`, set `PUBLIC_URL` (for example `https://cloud.example.com`).

## Settings

| Setting | Where | Default | Purpose |
| --- | --- | --- | --- |
| `PUID` / `PGID` | `.env` | `1000` / `1000` | User and group Cloudy runs as (owner of the files it writes) |
| `CLOUDY_ADMIN_USERNAME` / `CLOUDY_ADMIN_PASSWORD` | `.env` | `admin` / made on first start | First administrator, created on the first start |
| `TRUST_PROXY` | `.env` | off | Your reverse proxy's addresses or CIDR ranges; turns on real client addresses and HTTPS-only cookies (`true` believes any client) |
| `PUBLIC_URL` | `.env` | from each request | Address people open Cloudy at; passkeys and links in emails use it |
| `DATABASE_URL` | `.env` | built in | External PostgreSQL instead of the built-in one |
| Port | `docker-compose.yml` | `8080` | `"127.0.0.1:8080:8080"` behind a reverse proxy on the same host |
| Files | `docker-compose.yml` | `app-data` volume | A host folder works too, for example `/mnt/cloudy:/data` (NFS is fine) |
| Database | `docker-compose.yml` | `db-data` volume | Keep it on a local disk |
| Days in the trash, versions per file, sign-in length | *Administration → Settings* | `30` / `20` / `14` | Applied at once, no restart |

Names from older `.env` files still work; see [the last part of this guide](#moving-to-the-short-compose-and-env-files-server-117).

## Docker secrets

`CLOUDY_ADMIN_USERNAME`, `CLOUDY_ADMIN_PASSWORD` and `DATABASE_URL` can also be read from a file: add `_FILE` to the name
and give the file's path (server 2.4 or newer). The file must be readable by `PUID:PGID` (or by everyone); a final line
break is ignored. Setting both forms of one name, or a file Cloudy cannot read, stops the container with a message saying
which.

```yaml
services:
  cloudy:
    # ... as in docker-compose.yml, plus:
    environment:
      CLOUDY_ADMIN_PASSWORD_FILE: /run/secrets/cloudy_admin_password
    secrets: [cloudy_admin_password]
secrets:
  cloudy_admin_password:
    file: ./secrets/admin_password.txt
```

## Storing files on NFS or another disk

Your files live wherever the `/data` line in `docker-compose.yml` points. That folder holds uploads in progress,
versions and trash too, so everything moves together. To use an NFS share:

1. Mount the share on the host, for example `/mnt/cloudy` (add it to `/etc/fstab` so it mounts before Docker starts).
2. Make it writable by the user Cloudy runs as: `sudo chown 1000:1000 /mnt/cloudy`, or set `PUID`/`PGID` in `.env` to
   the NFS export's owner.
3. In `docker-compose.yml`, change the files line to `- /mnt/cloudy:/data`. Keep the database line on a local disk;
   databases on NFS risk corruption.
4. Run `docker compose up -d`.

If the folder is not writable, the app refuses to start and logs exactly which uid:gid needs access.

To move an existing install: stop the stack, copy the contents of the old storage (for the default volume:
`docker run --rm -v cloudy_app-data:/from -v /mnt/cloudy:/to alpine cp -a /from/. /to/`), change the line, and start
again.

## Updating

`docker-compose.yml` runs `ghcr.io/fahed-alhammadi/cloudy:latest`. To update to the newest release, run this in the
folder with your `docker-compose.yml`:

```sh
docker compose pull && docker compose up -d
```

The database schema moves forward by itself at startup. Your data stays in the volumes. What changed in each server
version, and anything you need to do before updating, is in [CHANGELOG.md](../../CHANGELOG.md). Take a
[backup](backup.md) first: the database does not go back to an older version by itself.

*Administration → Updates* says when a newer version is out: the server reads this project's public change log from
GitHub once a day (no account or file information is sent; switch it off under *Administration → Settings*). It never
updates itself.

## Moving to the short compose and .env files (server 1.17)

Older `docker-compose.yml` and `.env` files keep working, so this is optional. Switch in the **same folder**: the project
name and volume names are unchanged, so Cloudy finds your data. Keep the old files to copy from:

```sh
mv docker-compose.yml docker-compose.yml.old && mv .env .env.old
curl -fsSLO https://raw.githubusercontent.com/Fahed-Alhammadi/Cloudy/main/docker-compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/Fahed-Alhammadi/Cloudy/main/.env.example
```

Then carry over what you had changed, in either old file:

| Old setting | New place |
| --- | --- |
| `APP_PORT=9000`, `APP_BIND=127.0.0.1` | ports line in `docker-compose.yml`: `"127.0.0.1:9000:8080"` |
| `DATA_PATH=/mnt/cloudy` | files line in `docker-compose.yml`: `/mnt/cloudy:/data` |
| `DB_PATH=/srv/cloudy-db` | database line in `docker-compose.yml`: `/srv/cloudy-db:/var/lib/cloudy/db` |
| `APP_USER=1000:1000` | `PUID=1000` and `PGID=1000` in `.env` |
| `ADMIN_USER`, `ADMIN_PASSWORD` | `CLOUDY_ADMIN_USERNAME`, `CLOUDY_ADMIN_PASSWORD` in `.env` (used on the first start only) |
| `TRUST_PROXY`, `PUBLIC_URL`, `DATABASE_URL` | same names in `.env` |
| `TRASH_RETENTION_DAYS`, `MAX_VERSIONS`, `SESSION_DAYS` | *Administration → Settings* (server 1.17 copies your values there on its first start) |

Then run `docker compose up -d`. If `.env` still sets a custom `DATA_PATH` or `DB_PATH`, Cloudy stops with a message
instead of starting on empty storage.
