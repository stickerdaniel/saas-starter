#!/bin/bash
set -euo pipefail
if [ $# -ne 2 ]; then
  echo 'Usage: preview-host.sh <hostname of this machine> <file with the public deploy key>, tunnel token on stdin' >&2
  exit 2
fi
if [ "$(hostname)" != "$1" ]; then
  echo "This machine is $(hostname), not $1." >&2
  exit 1
fi
if [ "$(dpkg --print-architecture)" != amd64 ]; then
  echo 'docker/cloudflared.env pins the amd64 build of cloudflared only.' >&2
  exit 1
fi
. "$(dirname "$0")/cloudflared.env"
deploy_key=$(cat "$2")
if ! [[ $deploy_key =~ ^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp[0-9]+)\ [^$'\n']+$ ]] || ! ssh-keygen -l -f - <<< "$deploy_key" > /dev/null; then
  echo "$2 must hold exactly one public key." >&2
  exit 1
fi
token=$(cat)
token_json=$(base64 --decode <<< "${token//$'\n'/ }" 2> /dev/null | tr -d '\0') || token_json=
for key in a t s; do
  if ! [[ $token_json =~ ^\{.*\"$key\":\ *\"[^\"]+\".*\}$ ]]; then
    echo 'Standard input must hold the tunnel token alone.' >&2
    exit 1
  fi
done

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq nftables > /dev/null
cat > /etc/preview-firewall.nft << 'RULES'
table inet preview_firewall
delete table inet preview_firewall
table inet preview_firewall {
  chain input {
    type filter hook input priority filter - 10; policy drop;
    iifname "lo" accept
    ct state established,related accept
    udp sport . udp dport { 67 . 68, 547 . 546 } accept
    icmpv6 type { nd-router-advert, nd-neighbor-solicit, nd-neighbor-advert, mld-listener-query } accept
  }
  chain published {
    type filter hook forward priority filter - 10; policy accept;
    ct status dnat ct state new drop
  }
}
RULES
cat > /etc/systemd/system/preview-firewall.service << 'UNIT'
[Unit]
Description=Drop new connections to this machine
DefaultDependencies=no
Wants=network-pre.target
After=nftables.service
Before=network-pre.target sysinit.target shutdown.target
Conflicts=shutdown.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/preview-firewall.nft
ExecReload=/usr/sbin/nft -f /etc/preview-firewall.nft

[Install]
WantedBy=sysinit.target
UNIT
install -d /etc/systemd/system/docker.socket.d
cat > /etc/systemd/system/docker.socket.d/preview-firewall.conf << 'UNIT'
[Unit]
Requires=preview-firewall.service
After=preview-firewall.service
UNIT
systemctl daemon-reload
systemctl enable preview-firewall.service
systemctl reload-or-restart preview-firewall.service
echo 'The firewall is on. If this script stops with an error, keep this session open and run it again.'

install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $VERSION_CODENAME stable" \
  > /etc/apt/sources.list.d/docker.list
apt-get update -qq
apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin openssh-server > /dev/null
systemctl start docker.service

id deploy > /dev/null 2>&1 || useradd --create-home --shell /bin/bash --groups docker deploy
usermod --password '*' deploy
[ "$(docker info --format '{{.Swarm.LocalNodeState}}')" = active ] \
  || docker swarm init --advertise-addr 127.0.0.1 > /dev/null

cat > /usr/local/sbin/preview-egress << 'RULES'
#!/bin/sh
set -e
for range in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16; do
  iptables -C DOCKER-USER -i docker_gwbridge -d "$range" -j DROP 2> /dev/null \
    || iptables -I DOCKER-USER -i docker_gwbridge -d "$range" -j DROP
done
RULES
chmod 0755 /usr/local/sbin/preview-egress
cat > /etc/systemd/system/preview-egress.service << 'UNIT'
[Unit]
Description=Drop container traffic to private ranges
After=docker.service
Requires=docker.service
PartOf=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/preview-egress

[Install]
WantedBy=docker.service
UNIT

install -d -m 0700 -o deploy -g deploy /home/deploy/.ssh
printf '%s\n' "$deploy_key" > /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys
chmod 0600 /home/deploy/.ssh/authorized_keys
cat > /etc/ssh/sshd_config << 'CONF'
AllowUsers deploy
AuthenticationMethods publickey
AuthorizedKeysFile .ssh/authorized_keys
KbdInteractiveAuthentication no
PasswordAuthentication no
PermitRootLogin no
CONF
mkdir -p /run/sshd
sshd -t

download=$(mktemp)
trap 'rm -f "$download"' EXIT
curl -fsSL -o "$download" \
  "https://github.com/cloudflare/cloudflared/releases/download/$CLOUDFLARED_VERSION/cloudflared-linux-amd64"
echo "$CLOUDFLARED_SHA256  $download" | sha256sum --check --quiet
install -m 0755 "$download" /usr/local/bin/cloudflared
install -d -m 0700 /etc/cloudflared
(umask 077 && printf '%s' "$token" > /etc/cloudflared/token)
cat > /etc/systemd/system/cloudflared.service << 'UNIT'
[Unit]
Description=Cloudflare Tunnel of the preview host
After=network-online.target
Wants=network-online.target

[Service]
Type=notify
TimeoutStartSec=30
DynamicUser=yes
LoadCredential=token:/etc/cloudflared/token
ExecStart=/usr/local/bin/cloudflared --no-autoupdate tunnel run --token-file %d/token
CapabilityBoundingSet=
NoNewPrivileges=yes
ProtectHome=yes
ProtectSystem=strict
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable preview-egress.service cloudflared.service
systemctl restart ssh.service preview-egress.service cloudflared.service
while iptables -D INPUT -i docker_gwbridge -m conntrack --ctstate NEW -j DROP 2> /dev/null; do :; done

docker version --format 'Docker {{.Server.Version}}'
cloudflared --version
systemctl is-active preview-firewall.service ssh.service preview-egress.service cloudflared.service
echo 'Host key, for DEPLOY_SSH_KNOWN_HOSTS after the origin name:'
cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub
