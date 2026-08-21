#!/bin/sh
# sonarr-notify.sh — Sonarr Custom Script (Settings > Connect > Custom Script, trigger: On Import)
# Runs inside the Sonarr container. Only forwards metadata; the host decides what to do with it.

[ "$sonarr_eventtype" = "Download" ] || exit 0

WEBHOOK_URL="http://host.docker.internal:9099/import"

payload=$(cat <<EOF
{
  "app": "sonarr",
  "path": "${sonarr_episodefile_path}",
  "series_type": "${sonarr_series_type}",
  "tags": "${sonarr_series_tags}",
  "genres": "${sonarr_series_genres}",
  "audio_languages": "${sonarr_episodefile_mediainfo_audiolanguages}",
  "subtitles": "${sonarr_episodefile_mediainfo_subtitles}"
}
EOF
)

curl -s -X POST -H "Content-Type: application/json" -d "$payload" "$WEBHOOK_URL"
