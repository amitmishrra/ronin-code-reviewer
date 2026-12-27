FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    LOG_FORMAT=json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json config.example.yaml ./
COPY config.example.yaml ./config.yaml
# Hosted mode keeps installation settings here; mount a volume on it.
RUN mkdir -p /app/data && chown node:node /app/data
ENV RONIN_DATA_DIR=/app/data
VOLUME ["/app/data"]
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:8080/readyz || exit 1
# The server handles SIGTERM itself: it stops taking webhooks and lets running reviews finish.
STOPSIGNAL SIGTERM
CMD ["node", "--enable-source-maps", "dist/cli.js", "serve"]
