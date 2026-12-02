#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"
export SUPABASE_TELEMETRY_DISABLED=1

config="$HOME/.config/parko-backup"
archives="$HOME/parko-archives-chiffrees"
recipients="$config/destinataire.txt"
mkdir -p -m 700 "$config" "$archives"
exec 8>>"$config/sauvegarde.log"
exec >&8 2>&8

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" >&8; }

exec 9>"$config/sauvegarde.lock"
if ! flock -n 9; then
  log 'Une sauvegarde PARKO est déjà en cours.'
  exit 0
fi

stage=''
step='configuration'
cleanup() {
  local status=$?
  if [[ -n "$stage" ]]; then rm -rf -- "$stage"; fi
  if (( status != 0 )); then log "Échec de la sauvegarde PARKO pendant $step (code $status)."; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

target=$(<"$config/project-ref")
[[ "$target" =~ ^[a-z0-9]{20}$ ]]
test -s "$recipients"
cd "$config"
supabase=(npx --yes --prefer-offline supabase@3.4.0)

step='préparation de Docker'
for attempt in {1..24}; do
  if timeout 5 docker info >/dev/null 2>&1; then break; fi
  sleep 5
done
timeout 5 docker info >/dev/null

stamp=$(date -u +%Y%m%dT%H%M%SZ)
stage=$(mktemp -d "$archives/.parko-stage-XXXXXX")
mkdir -p "$stage/base" "$stage/photos" "$stage/lot"
log "Début de la sauvegarde PARKO $stamp."

step='export PostgreSQL'
"${supabase[@]}" db dump --remote="$target" --role-only -f "$stage/base/roles.sql"
"${supabase[@]}" db dump --remote="$target" -f "$stage/base/schema.sql"
"${supabase[@]}" db dump --remote="$target" --data-only --use-copy \
  -x storage.objects -x storage.buckets_vectors -x storage.vector_indexes -f "$stage/base/data.sql"
test -s "$stage/base/schema.sql"
test -s "$stage/base/data.sql"

step='inventaire du bucket'
inventory() {
  "${supabase[@]}" db query --remote="$target" --read-only \
    "select name, (metadata->>'size')::bigint as bytes,
            metadata->>'mimetype' as mime_type, updated_at
     from storage.objects where bucket_id = 'parko-plates' order by name;" -o json |
    node -e 'const result = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      const rows = Array.isArray(result) ? result : result.rows;
      if (!Array.isArray(rows) || rows.some(row => typeof row.name !== "string" ||
          row.name.split("/").some(part => !part || part === "." || part === ".." || /[\\\u0000]/.test(part)))) {
        throw new Error("Inventaire Storage invalide.");
      }
      console.log(JSON.stringify(rows));'
}
inventory >"$stage/base/inventaire-photos.json"

step='copie et contrôle des photos'
count=$(node -p 'require(process.argv[1]).length' "$stage/base/inventaire-photos.json")
if (( count > 0 )); then
  "${supabase[@]}" storage cp --experimental --remote="$target" --recursive \
    ss:///parko-plates/ "$stage/photos/"
fi
photo_source="$stage/photos"
if [[ -d "$photo_source/parko-plates" ]]; then photo_source="$photo_source/parko-plates"; fi

node --input-type=module - "$stage/base/inventaire-photos.json" "$photo_source" <<'NODE'
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const [, , inventoryFile, source] = process.argv;
const inventory = JSON.parse(readFileSync(inventoryFile, 'utf8'));
const files = readdirSync(source, { recursive: true, withFileTypes: true });
if (files.some(file => file.isSymbolicLink()) || files.filter(file => file.isFile()).length !== inventory.length) {
  throw new Error('Le nombre de fichiers copiés diffère de l’inventaire Storage.');
}
for (const { name, bytes } of inventory) {
  const photo = statSync(join(source, name));
  if (!photo.isFile() || (bytes !== null && photo.size !== Number(bytes))) {
    throw new Error('La taille d’un objet copié diffère de celle de Storage.');
  }
}
NODE

inventory >"$stage/inventaire-final.json"
if ! cmp -s "$stage/base/inventaire-photos.json" "$stage/inventaire-final.json"; then
  log 'Le bucket a changé pendant la copie. Relancer la sauvegarde.'
  exit 1
fi

step='chiffrement et contrôle du lot'
base_archive="parko-base-$stamp.tar.gz.age"
photos_archive="parko-photos-$stamp.tar.gz.age"
checksums="parko-$stamp.sha256"
tar -C "$stage" -czf - base | age -R "$recipients" -o "$stage/lot/$base_archive"
tar -C "$photo_source" --transform='s,^\.$,photos,;s,^\./,photos/,' -czf - . |
  age -R "$recipients" -o "$stage/lot/$photos_archive"
(
  cd "$stage/lot"
  sha256sum "$base_archive" "$photos_archive" >"$checksums"
  sha256sum -c "$checksums"
)
test ! -e "$archives/$stamp"
mv -T -- "$stage/lot" "$archives/$stamp"
log "Sauvegarde PARKO terminée. $count photo(s) vérifiée(s). Lot $archives/$stamp."
