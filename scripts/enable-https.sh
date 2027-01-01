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

    location ^~ /ios-ui/ {
        alias /opt/mail-push-stack/ios-ui/;
        expires 5m;
        add_header Cache-Control "public, max-age=300";
    }

    # Mobile full-width responsive reflow inside sandboxed email body iframes (desktop >640px untouched)
    location ~ ^/email/[^/]+/body {
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Accept-Language "zh-CN,zh;q=0.9";
        proxy_set_header Accept-Encoding "";
        proxy_buffering off;

        sub_filter_once on;
        sub_filter '</body>' '<style>@media (max-width:640px){html,body{margin:0!important;padding:4px 8px!important;width:100%!important;max-width:100vw!important;box-sizing:border-box!important;font-size:15px!important;line-height:1.55!important;-webkit-text-size-adjust:100%!important;overflow-wrap:break-word!important;word-wrap:break-word!important}table,tbody,thead,tfoot,tr,td,th,div,section,article{max-width:100%!important;min-width:0!important;box-sizing:border-box!important}body>table,body>div>table,body>center>table{width:100%!important}table[width],td[width]{width:auto!important;max-width:100%!important}img{max-width:100%!important;height:auto!important}pre,code{white-space:pre-wrap!important;word-break:break-word!important;max-width:100%!important}}</style></body>';
    }

    location / {
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Accept-Language "zh-CN,zh;q=0.9";
        proxy_set_header Accept-Encoding "";
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;

        sub_filter_once on;
        sub_filter '</head>' '<link rel="stylesheet" href="/ios-ui/apple-ios.css?v=20270101i"><script defer src="/ios-ui/apple-ios.js?v=20270101i"></script></head>';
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
