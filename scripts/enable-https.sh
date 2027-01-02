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
    keepalive_timeout 65s;

    gzip on;
    gzip_vary on;
    gzip_proxied any;
    gzip_comp_level 5;
    gzip_min_length 512;
    gzip_types text/plain text/css application/json application/javascript text/javascript image/svg+xml application/manifest+json;

    location ^~ /ios-ui/ {
        alias /opt/mail-push-stack/ios-ui/;
        expires 5m;
        add_header Cache-Control "public, max-age=300";
    }

    # Pass static assets directly with native compression & caching (6x faster PWA cold start!)
    location ^~ /assets/ {
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_connect_timeout 10s;
        proxy_hide_header Cache-Control;
        add_header Cache-Control "public, max-age=86400" always;
    }

    location = /assets/js/sw.js {
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        add_header Cache-Control "no-cache" always;
    }

    # Apple Mail / Gmail proportional fit-to-width mobile renderer inside sandboxed email body iframes
    # NEVER destroys HTML table/td widths (prevents broken borders/spliced cards); proportionally scales
    # fixed-width 516px-680px desktop HTML emails to fit phone width cleanly while keeping responsive & plain text 1:1.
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
        sub_filter '</head>' '<style>@media (max-width:640px){html{margin:0!important;padding:0!important;-webkit-text-size-adjust:100%!important}body{margin:0!important;padding:4px 6px!important;box-sizing:border-box!important}pre{white-space:pre-wrap!important;word-break:break-word!important;max-width:100%!important}img[data-remote-src]:not([src]){max-width:100%!important;height:auto!important}}</style></head>';
        sub_filter "parent.postMessage({type:'emailBodyReady'" "(function(){var f=function(){if(window.innerWidth>640){document.documentElement.style.zoom='';return;}var b=document.body;if(!b)return;document.documentElement.style.zoom='';var vw=window.innerWidth,cw=Math.max(b.scrollWidth||0,document.documentElement.scrollWidth||0);if(cw>vw+2&&vw>200){document.documentElement.style.zoom=Math.max(0.52,Math.min(1,(vw-4)/cw)).toFixed(4);}};f();window.addEventListener('load',f);window.addEventListener('resize',f);setTimeout(f,180);})();parent.postMessage({type:'emailBodyReady'";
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
        sub_filter '</head>' '<script src="/ios-ui/practical-init.js?v=20270102h"></script><link rel="stylesheet" href="/ios-ui/apple-ios.css?v=20270102h"><script defer src="/ios-ui/apple-ios.js?v=20270102h"></script></head>';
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
