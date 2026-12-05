FROM --platform=linux/386 ghcr.io/balintsoos/cs16-web-server@sha256:75a410e3406cbc525329df93216c740ca76d92d45b0da7e850ef762b4f106148 AS upstream-client

FROM --platform=$BUILDPLATFORM python:3.12-alpine AS game-assets

COPY --from=upstream-client /xashds/public/gamefiles.zip /gamefiles.zip
COPY scripts/game-assets.py /game-assets.py
RUN python3 /game-assets.py /gamefiles.zip /out/game-assets

FROM --platform=linux/amd64 golang:1.24.4-bookworm@sha256:57c2a5d8fa190d48c3ab19374eee0df78766263072c99c8d569c909335212f44 AS engine
WORKDIR /build
COPY engine ./engine
RUN ./engine/build.sh install-dependencies
COPY go.mod go.sum ./
COPY src/server ./src/server
RUN ./engine/build.sh compile

FROM debian:bookworm-slim AS hlds

ARG hlds_build=8308
ARG hlds_url="https://github.com/DevilBoy-eXe/hlds/releases/download/$hlds_build/hlds_build_$hlds_build.zip"

RUN groupadd -r xash && useradd -r -g xash -m -d /opt/xash xash
RUN usermod -a -G games xash

RUN apt-get -y update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    unzip \
    && apt-get -y clean

USER xash
WORKDIR /opt/xash
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

RUN mkdir -p /opt/xash/xashds

RUN curl -sLJO "$hlds_url" \
    && unzip "hlds_build_$hlds_build.zip" -d "/opt/xash/hlds_build_$hlds_build" \
    && cp -R "hlds_build_$hlds_build/hlds"/* xashds/ \
    && rm -rf "hlds_build_$hlds_build" "hlds_build_$hlds_build.zip"

# Fix warnings:
# couldn't exec listip.cfg
# couldn't exec banned.cfg
RUN touch /opt/xash/xashds/valve/listip.cfg
RUN touch /opt/xash/xashds/valve/banned.cfg

WORKDIR /opt/xash/xashds

# Copy default config
COPY configs/valve valve
COPY configs/cstrike cstrike

FROM --platform=linux/amd64 node:24-alpine AS client

WORKDIR /client

COPY package.json package.json
COPY package-lock.json package-lock.json
RUN npm ci
COPY vite.config.ts vite.config.ts
COPY tsconfig.json tsconfig.json
COPY src/client src/client
COPY scripts/install-client-libs.sh scripts/install-client-libs.sh
COPY --from=upstream-client /xashds/public/assets /tmp/upstream-assets
RUN sh scripts/install-client-libs.sh /tmp/upstream-assets src/client/src/client-libs

COPY scripts/prepare-chat-fonts.mjs scripts/prepare-chat-fonts.mjs
RUN npm run build

FROM upstream-client AS release-server
USER root
RUN rm -rf /xashds/public

FROM debian:bookworm-slim AS runtime

ENV XASH3D_BASEDIR=/xashds

RUN dpkg --add-architecture i386
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgcc-s1:i386 \
    libstdc++6:i386 \
    libgomp1:i386 \
    ca-certificates \
    openssl \
    python3 \
    && apt-get clean

RUN groupadd xashds && useradd -m -g xashds xashds
USER xashds
WORKDIR /xashds
ENV LD_LIBRARY_PATH=/xashds

COPY --from=client /client/src/client/dist ./public
COPY --from=game-assets /out/game-assets ./public/game-assets
COPY scripts/game-assets.py /usr/local/lib/cs16/game-assets.py
EXPOSE 27015/udp

# Start server
ENTRYPOINT ["./xash", "+ip", "0.0.0.0", "-port", "27015", "-game", "cstrike"]

# Default start parameters
CMD ["+map de_dust2", "+maxplayers", "16"]

FROM runtime AS source-runtime
COPY --from=hlds /opt/xash/xashds .
COPY --from=engine /out/ ./

FROM runtime AS final
COPY --from=release-server /xashds .
COPY --from=engine /out/ ./
COPY configs/valve valve
COPY configs/cstrike cstrike
