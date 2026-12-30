-- Cloudy schema. Applied idempotently at every start.

CREATE TABLE IF NOT EXISTS settings (
  key text PRIMARY KEY,
  value text NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  display_name text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  password_hash text NOT NULL,
  is_admin boolean NOT NULL DEFAULT false,
  disabled boolean NOT NULL DEFAULT false,
  quota_bytes bigint,                      -- NULL = unlimited
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS groups (
  id text PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id text NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Device tokens of the signed-in apps (Android, iPhone, desktop); the table name is historical.
CREATE TABLE IF NOT EXISTS app_passwords (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

-- The file tree. File contents live in
-- immutable blobs on disk (DATA_DIR/blobs/xx/<uuid>), so rename/move never touch disk.
-- Folder size/etag are propagated to ancestors on every change.
-- Trash = whole subtree stamped with the same deleted_at; trash_path keeps the origin.
CREATE TABLE IF NOT EXISTS nodes (
  id bigserial PRIMARY KEY,
  owner text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id bigint REFERENCES nodes(id) ON DELETE CASCADE,
  name text NOT NULL,
  is_dir boolean NOT NULL,
  size bigint NOT NULL DEFAULT 0,
  mime text NOT NULL DEFAULT 'application/octet-stream',
  blob text,
  etag text NOT NULL DEFAULT md5(random()::text),
  mtime timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  trashed_root boolean NOT NULL DEFAULT false,
  trash_path text
);
CREATE UNIQUE INDEX IF NOT EXISTS nodes_live_name ON nodes (parent_id, name) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS nodes_root ON nodes (owner) WHERE parent_id IS NULL;
CREATE INDEX IF NOT EXISTS nodes_parent ON nodes (parent_id);
CREATE INDEX IF NOT EXISTS nodes_owner_live ON nodes (owner, mtime DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS nodes_trash ON nodes (owner) WHERE trashed_root;
-- Storage used per account (usage() in files.ts: every upload, every /api/me): an owner's files with their size and
-- id, read from the index alone. No other index covers trashed files, so the sum used to read every user's rows.
CREATE INDEX IF NOT EXISTS nodes_owner_files ON nodes (owner) INCLUDE (size, id) WHERE NOT is_dir;
-- "Does anything refer to this blob?" (the daily sweep of leftover blobs, content hashes).
CREATE INDEX IF NOT EXISTS nodes_blob ON nodes (blob) WHERE blob IS NOT NULL;

CREATE TABLE IF NOT EXISTS versions (
  id bigserial PRIMARY KEY,
  node_id bigint NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  blob text NOT NULL,
  size bigint NOT NULL,
  mtime timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS versions_node ON versions (node_id, created_at DESC);
CREATE INDEX IF NOT EXISTS versions_blob ON versions (blob);

CREATE TABLE IF NOT EXISTS favorites (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id bigint NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, node_id)
);

-- Files a person opened in a viewer (web, iPhone, Android), for Recent. Only that person's own list: never shown to
-- administrators, gone with the account or the file. The newest 200 per person are kept (noteOpened).
CREATE TABLE IF NOT EXISTS file_opens (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id bigint NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  opened_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, node_id)
);
CREATE INDEX IF NOT EXISTS file_opens_user ON file_opens (user_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS file_opens_node ON file_opens (node_id);
-- "Remove from Recent" (server 2.13): the file leaves that person's Recent, nothing else happens to it. It comes back
-- when it changes or is opened after hidden_at. "Clear Recent" is users.recent_cleared_at (everything before it).
CREATE TABLE IF NOT EXISTS recent_hidden (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id bigint NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  hidden_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, node_id)
);
CREATE INDEX IF NOT EXISTS recent_hidden_node ON recent_hidden (node_id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS recent_cleared_at timestamptz;

-- User, group and public link shares.
CREATE TABLE IF NOT EXISTS shares (
  id bigserial PRIMARY KEY,
  node_id bigint NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  owner text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('user', 'group', 'link')),
  share_with text,
  can_edit boolean NOT NULL DEFAULT false,
  token text UNIQUE,
  password_hash text,
  expires_at timestamptz,
  label text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shares_node ON shares (node_id);
CREATE INDEX IF NOT EXISTS shares_with ON shares (type, share_with);

-- Resumable chunked uploads.
CREATE TABLE IF NOT EXISTS uploads (
  id text PRIMARY KEY,
  owner text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id bigint NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  name text NOT NULL,
  size bigint NOT NULL,
  received bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Who started it (a user, or a public link): checked again when the last chunk lands.
ALTER TABLE uploads ADD COLUMN IF NOT EXISTS user_id text REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE uploads ADD COLUMN IF NOT EXISTS share_id bigint REFERENCES shares(id) ON DELETE CASCADE;
-- Last chunk received: unfinished uploads expire a day after they last made progress.
ALTER TABLE uploads ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Calendars and contacts (CalDAV / CardDAV) were removed in 2.0: Cloudy is about files.
DROP TABLE IF EXISTS dav_changes, cards, addressbooks, calendar_objects, calendars;

-- Android APKs used to be uploaded to the server; they are on GitHub releases now.
DROP TABLE IF EXISTS app_releases;

-- Two-factor authentication (TOTP). totp_pending holds a secret during setup until confirmed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step bigint NOT NULL DEFAULT 0;
-- When the pending secret was made: a setup that is not confirmed within 15 minutes is void (it used to wait for
-- its code for ever). NULL with a pending secret = started before this column existed: void as well.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_at timestamptz;

CREATE TABLE IF NOT EXISTS recovery_codes (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);

-- Passkeys (WebAuthn). public_key is SPKI DER; alg is the COSE algorithm (-7 ES256, -8 EdDSA, -257 RS256).
CREATE TABLE IF NOT EXISTS passkeys (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id text NOT NULL UNIQUE,      -- base64url
  public_key bytea NOT NULL,
  alg integer NOT NULL,
  sign_count bigint NOT NULL DEFAULT 0,
  transports text[] NOT NULL DEFAULT '{}',
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id);

-- Live updates: changes to files and shares are announced on channel 'cloudy_changes' (delivered after
-- commit) and pushed to connected clients by events.ts. Folder size/etag propagation also notifies, so
-- parent listings show new sizes.
CREATE OR REPLACE FUNCTION cloudy_notify_node() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.parent_id, OLD.name, OLD.deleted_at, OLD.blob, OLD.size, OLD.mtime)
       IS NOT DISTINCT FROM (NEW.parent_id, NEW.name, NEW.deleted_at, NEW.blob, NEW.size, NEW.mtime) THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    PERFORM pg_notify('cloudy_changes', json_build_object('t', 'n', 'p', OLD.parent_id, 'o', OLD.owner)::text);
  END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id) THEN
    PERFORM pg_notify('cloudy_changes', json_build_object('t', 'n', 'p', NEW.parent_id, 'o', NEW.owner)::text);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS nodes_notify ON nodes;
CREATE TRIGGER nodes_notify AFTER INSERT OR UPDATE OR DELETE ON nodes FOR EACH ROW EXECUTE FUNCTION cloudy_notify_node();

CREATE OR REPLACE FUNCTION cloudy_notify_share() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s shares;
BEGIN
  s := COALESCE(NEW, OLD);
  IF s.type <> 'link' THEN
    PERFORM pg_notify('cloudy_changes', json_build_object('t', 's', 'k', s.type, 'w', s.share_with, 'o', s.owner,
      'p', (SELECT parent_id FROM nodes WHERE id = s.node_id))::text);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS shares_notify ON shares;
CREATE TRIGGER shares_notify AFTER INSERT OR UPDATE OR DELETE ON shares FOR EACH ROW EXECUTE FUNCTION cloudy_notify_share();

-- Email: one-time password reset links (token stored as SHA-256) and per-user notification choice.
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_shares boolean NOT NULL DEFAULT true;
-- The web app, the apps and emails are English only since 2.0.
ALTER TABLE users DROP COLUMN IF EXISTS language;
-- User shares point at users by name (no foreign key): ones left by accounts deleted with older versions would be inherited
-- by a new account with the same name. deleteUser removes them now; this clears the old ones.
DELETE FROM shares s WHERE s.type = 'user' AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s.share_with);
-- The same for groups (a share made at the moment its group was deleted).
DELETE FROM shares s WHERE s.type = 'group' AND NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = s.share_with);

-- SHA-256 of each blob's content (hex), for clients that compare files by content (desktop sync). Blobs are immutable
-- and every node/version has its own, so the hash belongs to the blob: copies get a row for their new blob, versions
-- and restores keep theirs, a content change brings a new blob. A table of its own (not a nodes column) so filling it
-- in later never fires the nodes_notify trigger (no live-update event) and never touches a node's etag. Missing rows
-- are computed in the background (files.ts hash queue + hourly backfill); rows of deleted blobs are cleared hourly.
CREATE TABLE IF NOT EXISTS blob_hashes (
  blob text PRIMARY KEY,
  sha256 text NOT NULL
);

-- 2.6: when a picture or video was taken (EXIF date, MP4/MOV header) and a video's length in seconds, read once per
-- blob for the Photos page (media.ts). A row without a date = the file says nothing (the page uses the file's date).
-- Like blob_hashes: no notify trigger, never touches a node; rows of deleted blobs are cleared hourly.
CREATE TABLE IF NOT EXISTS media_info (
  blob text PRIMARY KEY,
  taken timestamptz,
  duration real
);

-- 1.18.1: a quota of 0 means unlimited (the admin form's "empty or 0"). Accounts saved with 0 before were refused every
-- upload while every screen showed "no quota"; they get what the screens promised.
UPDATE users SET quota_bytes = NULL WHERE quota_bytes = 0;

-- 1.19: the account's time zone (IANA name). Events from clients that send no zone, and the apps' link expiry dates,
-- are read in it.
ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone text;

-- 1.19: an upload that must not replace a file of the same name ("Keep both"; always for public-link visitors).
ALTER TABLE uploads ADD COLUMN IF NOT EXISTS no_overwrite boolean NOT NULL DEFAULT false;

-- Profile pictures: a small JPEG, PNG or WebP per account (≤ 1 MiB, ≤ 2048 px a side, checked on upload), shown to
-- signed-in users next to names. etag = short hash of the bytes: the picture's address carries it (?v=), so it can be
-- cached for good. A table of its own: user rows are read on every request, the pictures rarely.
CREATE TABLE IF NOT EXISTS avatars (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data bytea NOT NULL,
  mime text NOT NULL,
  etag text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Invitations: an administrator invites someone, who chooses their own username and password through a one-time link
-- (valid 7 days; the token is stored as SHA-256). Never grants admin rights. Expired ones are deleted hourly.
CREATE TABLE IF NOT EXISTS invitations (
  id bigserial PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  email text NOT NULL DEFAULT '',
  display_name text NOT NULL DEFAULT '',
  quota_bytes bigint,                      -- NULL = unlimited
  groups text[] NOT NULL DEFAULT '{}',     -- group names; ones deleted meanwhile are skipped when the account is made
  invited_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  emailed_at timestamptz
);

-- Batch uploads already stored (POST /api/uploads/batch with "batch": <id>), written in the same transaction as their
-- files. A sender whose answer was lost sends the same batch again and gets these results back instead of a second
-- copy (or a needless version) of every file. Kept a day (expireUploads).
CREATE TABLE IF NOT EXISTS upload_batches (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id text NOT NULL,
  results jsonb NOT NULL,              -- per file: {"id": <node id>} or {"status", "error"}
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

-- Chunked uploads that were refused when their last chunk landed (folder gone, access withdrawn, quota, a folder of
-- that name) or that could not be stored within a day. The apps read "upload not found" after the last chunk as
-- "stored" (the session ends when its file is saved), so a refusal whose answer was lost must not look like that:
-- the id keeps answering with the refusal for a day (api/files.ts `refusal`, expireUploads). The part file is gone.
-- Folders made through an upload link, in all (api/shares.ts LINK_FOLDERS): visitors cannot fill the database with them.
ALTER TABLE shares ADD COLUMN IF NOT EXISTS folders_made int NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS upload_refusals (
  id text PRIMARY KEY,
  user_id text REFERENCES users(id) ON DELETE CASCADE, -- who started it (null: a public link); only they may ask
  status int NOT NULL,
  error text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Administration → Security and Overview: sign-ins, password and two-step changes, administrators' changes (activity.ts).
-- Names and short facts only: never a password, token or code. Kept 90 days (pruneEvents).
CREATE TABLE IF NOT EXISTS audit_events (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL,                  -- e.g. signin, signin.failed, password.changed, admin.user.edited
  level text NOT NULL DEFAULT 'info',  -- info | warning
  actor text,                          -- the account that did it (no foreign key: the event stays when it goes)
  subject text,                        -- the account it concerns
  detail text NOT NULL DEFAULT '',
  ip text
);
CREATE INDEX IF NOT EXISTS audit_events_at ON audit_events (at);

-- When the account last used Cloudy (written at most every 5 minutes by a signed-in request): Administration → Users.
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;
