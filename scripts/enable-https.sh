#!/usr/bin/env bash
# Issue Let's Encrypt certificates via webroot and switch Nginx to HTTPS
# Usage:
#   MAIL_DOMAIN=mail.example.com NTFY_DOMAIN=ntfy.example.com sudo -E ./scripts/enable-https.sh
set -euo pipefail

MAIL_DOMAIN="${MAIL_DOMAIN:?Set MAIL_DOMAIN (e.g. mail.example.com)}"
NTFY_DOMAIN="${NTFY_DOMAIN:?Set NTFY_DOMAIN (e.g. ntfy.example.com)}"
CERTBOT_WEBROOT="${CERTBOT_WEBROOT:-/var/www/certbot}"
# Default listens on standard 443; set HTTPS_LISTEN="127.0.0.1:14443 ssl proxy_protocol" for SNI stream setups.
HTTPS_LISTEN="${HTTPS_LISTEN:-443 ssl}"

certbot certonly --webroot -w "$CERTBOT_WEBROOT" -d "$MAIL_DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring
certbot certonly --webroot -w "$CERTBOT_WEBROOT" -d "$NTFY_DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring

cat >/etc/nginx/sites-available/"${MAIL_DOMAIN}".conf <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${MAIL_DOMAIN};

    location ^~ /.well-known/acme-challenge/ {
        root ${CERTBOT_WEBROOT};
        default_type "text/plain";
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}

server {
    listen ${HTTPS_LISTEN};
    http2 on;
    server_name ${MAIL_DOMAIN};

    ssl_certificate /etc/letsencrypt/live/${MAIL_DOMAIN}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${MAIL_DOMAIN}/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;

    client_max_body_size 50m;

    location / {
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Accept-Language "zh-CN,zh;q=0.9";
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
EOF

cat >/etc/nginx/sites-available/"${NTFY_DOMAIN}".conf <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${NTFY_DOMAIN};

    location ^~ /.well-known/acme-challenge/ {
        root ${CERTBOT_WEBROOT};
        default_type "text/plain";
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}

server {
    listen ${HTTPS_LISTEN};
    http2 on;
    server_name ${NTFY_DOMAIN};

    ssl_certificate /etc/letsencrypt/live/${NTFY_DOMAIN}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${NTFY_DOMAIN}/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;

    client_max_body_size 15m;

    location / {
        proxy_pass http://127.0.0.1:8095;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Accept-Language "zh-CN,zh;q=0.9";
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
EOF

ln -sf /etc/nginx/sites-available/"${MAIL_DOMAIN}".conf /etc/nginx/sites-enabled/"${MAIL_DOMAIN}".conf
ln -sf /etc/nginx/sites-available/"${NTFY_DOMAIN}".conf /etc/nginx/sites-enabled/"${NTFY_DOMAIN}".conf

nginx -t
systemctl reload nginx
echo "HTTPS enabled for https://${MAIL_DOMAIN} and https://${NTFY_DOMAIN}"
