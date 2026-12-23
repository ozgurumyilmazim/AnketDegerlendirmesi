FROM postgres:15-alpine

# curl is used for SMTP alert emails and heartbeat webhook pings.
RUN apk add --no-cache curl ca-certificates
