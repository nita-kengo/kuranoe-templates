#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
[[ "$EUID" != 0 && -n "${HOME:-}" ]] || exit 1
profile="${1:-threaddeck.json}"
app="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["app"])' "$profile")"
[[ "$app" =~ ^[a-z][a-z0-9-]{1,48}$ ]] || exit 1
command -v gh >/dev/null
/usr/bin/python3 -c 'import sys; assert sys.version_info >= (3,12)'
target="$HOME/.local/share/kuranoe-deploy/$app"
units="$HOME/.config/systemd/user"
timer="kuranoe-deploy@$app.timer"
if systemctl --user is-active --quiet "$timer"; then
  echo 'このタイマーは稼働中です。重複登録しません。'
  exit 0
fi
for file in kuranoe-deploy@.{service,timer}; do
  if [[ -e "$units/$file" ]] && ! cmp -s "$file" "$units/$file"; then
    echo '既存の共通ユニットと異なるため更新しません。' >&2; exit 1
  fi
done
/usr/bin/python3 deploy.py check "$profile"
mkdir -p "$target" "$units"
install -m 600 deploy.py "$target/deploy.py"
install -m 600 "$profile" "$target/profile.json"
install -m 600 kuranoe-deploy@.{service,timer} "$units/"
systemctl --user daemon-reload
systemctl --user enable --now "$timer"
systemctl --user is-active "$timer"
