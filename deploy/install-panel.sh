#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
unit=wlanpi-fpms.service
launcher=/usr/local/lib/wipi_panel.py
conf=/etc/systemd/system/$unit.d/50-wipi-survey.conf
python=/opt/wlanpi-fpms/bin/python
backup=$(mktemp -d)
trap 'rm -rf "$backup"' EXIT
paths=("$launcher" "$conf" /usr/local/lib/{panel_screen,panel_network,network_menu}.py)
for path in "${paths[@]}"; do
    if [[ -f $path ]]; then cp -p "$path" "$backup/"; fi
done
rollback() {
    trap - ERR
    for path in "${paths[@]}"; do
        if [[ -f $backup/${path##*/} ]]; then cp -p "$backup/${path##*/}" "$path"; else rm -f "$path"; fi
    done
    systemctl daemon-reload
    systemctl restart "$unit"
    exit 1
}
trap rollback ERR
# FPMS changes cwd during import; keep this release's sibling modules resolvable.
PYTHONPATH="$PWD" "$python" -B -c 'import wipi_panel'
install -m644 panel_screen.py panel_network.py network_menu.py wipi_panel.py /usr/local/lib/
printf '[Service]\nRestart=on-failure\nRestartSec=3s\nRuntimeDirectory=wipi-network\nExecStart=\nExecStart=%s %s\n' "$python" "$launcher" > "$backup/dropin"
install -Dm644 "$backup/dropin" "$conf"
systemctl daemon-reload
systemctl restart "$unit"
systemctl is-active --quiet "$unit"
if grep -qx classic /etc/wlanpi-state; then
    invocation=$(systemctl show -p InvocationID --value "$unit")
    # FPMS sends READY before constructing the menu. Wait for this launch only.
    grep -Fm1 'Apps > WiPi Survey registered' < <(
        timeout 20 journalctl -f -n all "_SYSTEMD_INVOCATION_ID=$invocation" -o cat
    )
fi
