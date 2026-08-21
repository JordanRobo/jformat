#!/bin/sh
# radarr-notify.sh — Radarr Custom Script (Settings > Connect > Custom Script, trigger: On Import)
# Runs inside the Radarr container. Only forwards metadata; the host decides what to do with it.

[ "$radarr_eventtype" = "Download" ] || exit 0

WEBHOOK_URL="http://host.docker.internal:9099/import"

payload=$(cat <<EOF
{
  "app": "radarr",
  "path": "${radarr_moviefile_path}",
  "original_language": "${radarr_movie_originallanguage}",
  "tags": "${radarr_movie_tags}",
  "genres": "${radarr_movie_genres}",
  "audio_languages": "${radarr_moviefile_mediainfo_audiolanguages}",
  "subtitles": "${radarr_moviefile_mediainfo_subtitles}"
}
EOF
)

curl -s -X POST -H "Content-Type: application/json" -d "$payload" "$WEBHOOK_URL"
