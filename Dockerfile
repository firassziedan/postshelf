# PostShelf: the server runs its TypeScript directly (Node's type stripping), so only the web app is built.
#
#   docker compose up -d --build        (see docker-compose.yml)
#
# The container starts as root only to give /app/data and /app/media to the server's user (PUID/PGID, else the
# owner of the data folder, else 1000), then drops to that user before anything else runs: see docker/entrypoint.mjs.

# ---- build: the web app (needs the dev dependencies: Vite, Tailwind, React plugin)
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ---- runtime: production dependencies, the server sources and the built web app
FROM node:26-slim
LABEL org.opencontainers.image.title="PostShelf" \
      org.opencontainers.image.description="A private, local-first library for the posts you saved on Instagram. Not affiliated with Instagram or Meta." \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/FirassZiedan/postshelf" \
      org.opencontainers.image.url="https://github.com/FirassZiedan/postshelf"
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server/src ./server/src
COPY server/scripts ./server/scripts
COPY shared ./shared
COPY docker ./docker
COPY LICENSE ./
COPY --from=build /app/web/dist ./web/dist
# The library and downloads live in volumes; created here so that a new named volume starts out as the node user's,
# owner-only like everything the server makes.
RUN mkdir -p data media && chown node:node data media && chmod 700 data media
VOLUME ["/app/data", "/app/media"]
# The relay's port; publish it on the host's loopback only (127.0.0.1:4317:4318), see docker-compose.yml.
EXPOSE 4318
# Healthy while the server answers /api/health inside the container (node, since the slim image has no curl).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["node", "docker/healthcheck.mjs"]
STOPSIGNAL SIGTERM
CMD ["node", "docker/entrypoint.mjs"]
