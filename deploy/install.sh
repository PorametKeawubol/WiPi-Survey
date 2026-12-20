#!/bin/bash
# Run from an extracted ARM64 build containing backend, vendor, frontend/dist and deploy.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
unit=/etc/systemd/system/wifi-survey.service
proxy=/etc/nginx/sites-enabled/wipi.conf
app=/opt/wifi-survey
ip=${1:?supply the sensor LAN IPv4 address}
python3 -c 'import ipaddress,sys; ipaddress.IPv4Address(sys.argv[1])' "$ip"
test -f frontend/dist/index.html
test -d vendor
PYTHONPATH="$root/vendor" python3 -B -c 'import backend.app, uvicorn'
if ! getent passwd wipi >/dev/null; then
    useradd --system --user-group --no-create-home --home-dir /var/lib/wifi-survey --shell /usr/sbin/nologin wipi
fi
backup=$(mktemp -d /root/wipi-release.XXXXXXXX)
echo "Previous release: $backup"
for path in "$unit" "$unit.d" "$proxy" /usr/local/sbin/wipi-select-radios; do
    if [ -e "$path" ]; then cp -a "$path" "$backup/"; fi
done
install -d -m 700 /etc/wipi
if [ ! -e /etc/wipi/tls.pem ]; then
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 365 -subj '/CN=WiPi Survey' \
        -addext "subjectAltName=IP:$ip,DNS:$(hostname).local" -keyout /etc/wipi/tls.key -out /etc/wipi/tls.pem
fi
openssl x509 -in /etc/wipi/tls.pem -checkip "$ip" -noout | grep -q 'does match'
install -d -m 755 "$backup/release"
cp -r backend frontend vendor "$backup/release/"
chown -R root:root "$backup/release"
chmod -R u=rwX,go=rX "$backup/release"
rollback() {
    trap - ERR
    set +e
    systemctl stop wifi-survey
    if [ -d "$backup/previous" ]; then
        if [ -d "$app" ]; then mv "$app" "$backup/rejected"; fi
        mv "$backup/previous" "$app"
    fi
    for path in "$unit" "$unit.d/full-survey.conf" "$proxy" /usr/local/sbin/wipi-select-radios; do
        copy="$backup/${path##*/}"
        if [[ $path = "$unit.d/full-survey.conf" ]]; then copy="$backup/wifi-survey.service.d/full-survey.conf"; fi
        if [ -f "$copy" ]; then cp -a "$copy" "$path"; else rm -f "$path"; fi
    done
    systemctl reload nginx
    systemctl daemon-reload
    sleep 1
    systemctl start wifi-survey
    echo 'Deployment failed; previous configuration restored' >&2
    exit 1
}
systemctl stop wifi-survey
trap rollback ERR
mv "$app" "$backup/previous"
mv "$backup/release" "$app"
install -m 644 deploy/systemd/wifi-survey.service "$unit"
install -Dm644 deploy/systemd/full-survey.conf "$unit.d/full-survey.conf"
install -m 755 deploy/wipi-select-radios /usr/local/sbin/wipi-select-radios
install -m 644 deploy/wipi.conf "$proxy"
nginx -t
systemctl daemon-reload
systemctl enable --now wifi-survey
systemctl reload nginx
curl --retry 8 --retry-connrefused --retry-delay 1 -fsS --cacert /etc/wipi/tls.pem "https://$ip:8090/api/session" | grep -q '"setup"'
curl -fsS --cacert /etc/wipi/tls.pem "https://$ip:8090/" | grep -q 'WiPi Survey'
trap - ERR
if [[ -x /opt/wlanpi-fpms/bin/python ]]; then
    bash deploy/install-panel.sh
fi
printf 'WiPi Survey ready at https://%s:8090\n' "$ip"
