# Outbound public data only. Keep TLS on the existing virtual host.
location = /api/v1/internal/qideng/live {
    access_log off;
    proxy_pass http://127.0.0.1:8793;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Cookie "";
    proxy_set_header Authorization "";
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 70s;
    proxy_send_timeout 25s;
    proxy_buffering off;
    proxy_cache off;
}
