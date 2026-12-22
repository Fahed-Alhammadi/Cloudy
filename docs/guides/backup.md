# Backup, restore and going back a version

Cloudy keeps two things: the database (the `db-data` volume, or your folder) and the files (`app-data`). Back them up
together. Cloudy does not make backups by itself; *Administration → Backup* has a short guide to it.

## Back up

For a consistent database dump while Cloudy runs:

```sh
docker exec -u node cloudy pg_dump -h /run/cloudy -U cloudy cloudy > cloudy.sql
```

Use your `PUID` instead of `node` if you changed it, for example `-u 1001`.

Take the dump first and copy the files right after it, at a quiet time. A file uploaded in between is then in the copy
but not in the dump, which only costs disk space. The other order leaves the database pointing at files the copy does
not have. Something deleted for good in between, such as an emptied trash, is missing from the copy either way; for a
copy that matches exactly, stop Cloudy first.

Keep the copy somewhere else: a backup on the same disk does not survive that disk.

## Restore

Put the files back into the `app-data` volume (or your folder), start Cloudy, then replace its database with the dump
and restart:

```sh
docker compose up -d
docker exec -u node cloudy psql -h /run/cloudy -U cloudy -d postgres -c 'DROP DATABASE cloudy WITH (FORCE)' -c 'CREATE DATABASE cloudy'
docker exec -i -u node cloudy psql -h /run/cloudy -U cloudy -d cloudy -1 -q -o /dev/null < cloudy.sql
docker compose restart
```

If you copied both volumes while Cloudy was stopped instead, put both back and start it: nothing else is needed.

### Files the database does not know

Once a day Cloudy moves stored files that its database does not know into `leftover/` in the files volume, and deletes
them 30 days later (they are what a crash can leave behind). After restoring an older dump, the files uploaded since
then are such files. If you then want a newer dump after all, move them back from `leftover/` into
`blobs/<first two characters of the name>/` before loading it.

## Going back a version

The database only moves forward: a newer server may add to it, and an older one is not tested against that. To go back,
set the version in `docker-compose.yml` (for example `image: ghcr.io/fahed-alhammadi/cloudy:2.13.0` instead of
`:latest`) and restore the backup you made before the update. That is the reason to take one before every update.
