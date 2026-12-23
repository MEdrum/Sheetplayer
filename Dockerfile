FROM node:24-trixie-slim AS build
WORKDIR /app

COPY package*.json ./
RUN npm ci
RUN apt-get update \
  && apt-get install -y --no-install-recommends git \
  && rm -rf /var/lib/apt/lists/*
COPY src ./src
COPY static ./static
COPY jsconfig.json svelte.config.js vite.config.ts ./
ARG SHEETPLAYER_REVISION
ARG SHEETPLAYER_COMMIT
RUN --mount=type=bind,source=.,target=/source SHEETPLAYER_GIT_ROOT=/source npm run build

FROM node:24-trixie-slim AS runtime
ARG TARGETARCH
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
ENV DATA_DIR=/app/data MUSESCORE_BIN=/opt/musescore/AppRun GDOWN_BIN=/opt/gdown/bin/gdown
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl ffmpeg fonts-dejavu-core libasound2t64 libdbus-1-3 libegl1 libfontconfig1 \
    libfreetype6 libgl1 libglib2.0-0t64 libnss3 libsm6 libx11-xcb1 libxcb-cursor0 \
    libxcb-icccm4 libxcb-image0 libxcb-keysyms1 libxcb-render-util0 libxcb-xkb1 \
    libxkbcommon-x11-0 python3-venv xvfb \
  && python3 -m venv /opt/gdown \
  && /opt/gdown/bin/pip install --no-cache-dir gdown==6.5.2 \
  && case "$TARGETARCH" in \
       amd64) arch=x86_64; sha=afd44bd4917225b6ec6e7030ed2e9085250ac5f33e5ff617d7f9cdab7b4d5979 ;; \
       arm64) arch=aarch64; sha=384b02f16147eb1dcdf7f75fd41f6dbee8faaa1cd7aa0d2b9e396e1b6b204eba ;; \
       *) echo "Unsupported MuseScore Studio architecture: $TARGETARCH"; exit 1 ;; \
     esac \
  && curl -fsSL "https://github.com/musescore/MuseScore/releases/download/v4.7.8/MuseScore-Studio-4.7.8.261202124-${arch}.AppImage" -o /tmp/MuseScore.AppImage \
  && echo "$sha  /tmp/MuseScore.AppImage" | sha256sum -c - \
  && chmod +x /tmp/MuseScore.AppImage \
  && cd /opt && /tmp/MuseScore.AppImage --appimage-extract >/dev/null \
  && mv /opt/squashfs-root /opt/musescore \
  && chmod -R a+rX /opt/musescore \
  && rm -rf /tmp/MuseScore.AppImage /var/lib/apt/lists/*

COPY --from=build /app/build ./build
COPY --from=build /app/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force \
  && install -d -m 1777 /tmp/.X11-unix \
  && mkdir -p /app/data && chown -R node:node /app/data

COPY --chmod=755 deploy/start.sh /usr/local/bin/start-sheetplayer
COPY --chmod=644 deploy/deployment-time.sh /usr/local/lib/sheetplayer/deployment-time.sh
USER node
ENV HOME=/home/node
ENV BODY_SIZE_LIMIT=256M
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"

ENTRYPOINT ["/usr/local/bin/start-sheetplayer"]
CMD ["node", "build"]
