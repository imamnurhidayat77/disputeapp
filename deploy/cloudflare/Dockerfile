# Image for Cloudflare Containers (linux/amd64). Build context is the repository root (see wrangler.jsonc).
FROM node:22-bookworm-slim
ARG LITESTREAM_VERSION=0.5.21
ARG LITESTREAM_SHA256=c6bf22d41d4d33a1b7bdcab72babba74f412d20b3404ac4079dd32902c914cb6
# tesseract reads scanned PDF pages (OCR); its "osd" data detects sideways and upside-down scans.
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-osd ca-certificates curl \
  && curl -fsSL -o /tmp/litestream.tgz "https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-${LITESTREAM_VERSION}-linux-x86_64.tar.gz" \
  && echo "${LITESTREAM_SHA256}  /tmp/litestream.tgz" | sha256sum -c - \
  && tar -xzf /tmp/litestream.tgz -C /usr/local/bin litestream \
  && rm /tmp/litestream.tgz && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
COPY deploy/cloudflare/litestream.yml /etc/litestream.yml
ENV NODE_ENV=production PORT=3001 DATA_DIR=/data
# Run as the unprivileged "node" user, never root.
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 3001
CMD ["sh", "deploy/cloudflare/start.sh"]
