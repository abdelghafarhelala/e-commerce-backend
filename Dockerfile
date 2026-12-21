# Phase 11, Step 6: one image for the API and the worker.
# Build:  docker build -t ecommerce-api .
# API:    docker run -p 3001:3001 --env-file <settings> ecommerce-api
# Worker: docker run --env-file <settings> ecommerce-api node dist/worker
# Settings (MONGO_URI, JWT keys...) are given when the container starts,
# never baked in: .dockerignore keeps every .env file out.

# ---- Stage 1: the workshop (compiler and dev packages; thrown away) ----
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Exactly the versions in package-lock.json. --ignore-scripts: no package
# runs its own install script; bcrypt, sharp and msgpackr ship ready-built
# files for Alpine, so none is needed.
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts
# What the server never loads, removed by hand (about 100 MB). Each one is
# checked by starting the image with SENTRY_DSN set and using the API
# (Phase 11, Step 6):
# - @sentry/node's plugins for build tools (webpack, vite, nitro);
# - TypeScript, an optional extra of valibot (a validation library);
# - sharp's image library for "glibc" Linux: Alpine uses "musl".
RUN rm -rf \
      node_modules/@sentry/bundler-plugins node_modules/sentry \
      node_modules/webpack node_modules/minimizer-webpack-plugin \
      node_modules/oxc-parser node_modules/@oxc-parser \
      node_modules/typescript \
      node_modules/@img/sharp-libvips-linux-* node_modules/@img/sharp-linux-*

# ---- Stage 2: what runs (only the finished result) ----
FROM node:26-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
# Not root: a bug that lets someone run code gives them less power.
USER node
EXPOSE 3001
# The platform usually asks /health/ready itself; this is for plain Docker.
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3001}/health/live" || exit 1
# Node itself, not "npm start": so SIGTERM reaches OUR process and the
# graceful shutdown (src/shutdown.ts) runs. Give it time to finish:
# docker stop -t 30, or the platform's "stop timeout" setting.
CMD ["node", "dist/main"]
