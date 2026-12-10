# OpenPixel Cloud. Coolify: "Docker image" ghcr.io/sophne/openpixel-cloud:<version> (built by .github/workflows/
# release.yml on v* tags), port 8080, health check /ready. Self-hosting: compose.yml next to this file.
# Multi-stage: the build tools stay out of the final image, which runs as a non-root user with only the production
# packages. Base images are pinned by digest (Dependabot keeps them current).
# The build context is the repository (docker build -f cloud/Dockerfile .): the server runs the OpenPixel core
# (core/, compiled to WebAssembly) to save live rooms, and serves the web editor (desktop/, built for the browser).
# What the context holds: Dockerfile.dockerignore.

# The core, once for every platform (WebAssembly is the same everywhere). wasm-bindgen must be exactly the version
# of the wasm-bindgen crate in core/wasm/Cargo.toml.
FROM --platform=$BUILDPLATFORM rust:1-alpine@sha256:18f976945a72e7862f00f6aa3b3c96e4abb0db4316dbb098498b0eb1b936c915 AS core
RUN apk add --no-cache musl-dev \
 && rustup target add wasm32-unknown-unknown \
 && cargo install wasm-bindgen-cli --version 0.2.100 --locked
WORKDIR /src/core
COPY core ./
RUN cargo build --release --locked --target wasm32-unknown-unknown -p openpixel-wasm \
 && wasm-bindgen --target web --out-dir /core-pkg target/wasm32-unknown-unknown/release/openpixel_wasm.wasm

# The web editor (desktop/web, built for the browser): served by the server at /, /s/… and /invite/… (src/web.ts).
# It bundles the app's logic (desktop/host), the server's contract (cloud/src/contract) and the same core.
FROM --platform=$BUILDPLATFORM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS web
WORKDIR /src/desktop
COPY desktop/package.json desktop/package-lock.json ./
# No install scripts: Electron's would download the desktop app's runtime, which the web editor doesn't use.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY desktop ./
COPY cloud/src/contract /src/cloud/src/contract
COPY --from=core /core-pkg ./core-pkg
RUN npx vite build --config vite.web.config.ts && rm -f web/dist/assets/*.map

FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS deps
WORKDIR /app
COPY cloud/package.json cloud/package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY cloud ./
RUN npm run build

FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS prod-deps
WORKDIR /app
COPY cloud/package.json cloud/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS run
WORKDIR /app
# The version the image reports at /version and in discovery: set by the release workflow from the tag.
ARG OPENPIXEL_VERSION=dev
ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    WEB_DIR=/app/web \
    OPENPIXEL_VERSION=$OPENPIXEL_VERSION
RUN addgroup -S -g 1001 cloud && adduser -S -u 1001 -G cloud cloud \
 && mkdir -p /data/files && chown cloud:cloud /data/files && chmod 0700 /data/files
COPY --from=prod-deps --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/dist ./dist
COPY --from=core --chown=root:root /core-pkg ./core-pkg
COPY --chown=root:root cloud/package.json ./
COPY --chown=root:root cloud/drizzle ./drizzle
COPY --chown=root:root cloud/public ./public
COPY --from=web --chown=root:root /src/desktop/web/dist ./web
# Everything is owned by root and read-only for the server's user: it can't rewrite its own code.
RUN ln -s /app/dist/cli.mjs /usr/local/bin/openpixel-cloud && chmod 0755 /app/dist/cli.mjs
USER cloud
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "/app/dist/cli.mjs"]
CMD ["serve"]
