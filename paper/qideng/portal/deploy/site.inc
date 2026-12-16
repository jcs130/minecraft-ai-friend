# In the HTTPS server block for this portal only. Leave ACME, TLS, accounts, downloads,
# legacy synchronization, map and live streams unchanged. Apply only after testing the board.
location = / {
    proxy_pass http://127.0.0.1:8793;
    proxy_set_header Cookie "";
    proxy_set_header Authorization "";
    proxy_set_header Host $host;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
}
location = /index.html {
    proxy_pass http://127.0.0.1:8793;
    proxy_set_header Cookie "";
    proxy_set_header Authorization "";
    proxy_set_header Host $host;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
}
location ^~ /qideng/ {
    proxy_pass http://127.0.0.1:8793;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header Cookie "";
    proxy_set_header Authorization "";
    proxy_set_header Host $host;
    proxy_max_temp_file_size 0;
}
location ^~ /api/v1/qideng/ {
    access_log off;
    proxy_pass http://127.0.0.1:8793;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header Cookie "";
    proxy_set_header Authorization "";
    proxy_set_header Host $host;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 12s;
}
location = /station {
    proxy_pass http://127.0.0.1:8790/;
    proxy_http_version 1.1;
    proxy_set_header Host mc.kangqiang.site;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header Connection "";
    proxy_set_header Accept-Encoding "";
    sub_filter_once on;
    sub_filter '</head>' '<script type="module" src="/qideng/station.mjs"></script></head>';
}
