FROM alpine:3.23

RUN apk add --no-cache minio \
    && addgroup -S -g 10001 storage \
    && adduser -S -D -u 10001 -G storage storage \
    && install -d -o storage -g storage /data

USER storage
ENTRYPOINT ["minio"]
