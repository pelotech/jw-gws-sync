# Builds on the runner's own platform (no QEMU); sharp's native binary is
# picked for the target CPU (glibc, as in the distroless image).
FROM --platform=$BUILDPLATFORM node:26-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS builder
ARG TARGETARCH
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --os=linux --libc=glibc \
      --cpu="$(if [ "$TARGETARCH" = amd64 ]; then echo x64; else echo "$TARGETARCH"; fi)"

# Distroless: node + the app only (no shell or package manager)
FROM gcr.io/distroless/nodejs26-debian13@sha256:a307edfda334371b461bf80568737212ebe54ce19db8d52a258b97b89d9350ed
WORKDIR /app
COPY --from=builder /app/node_modules ./node_modules
COPY package.json main.ts ./
COPY src/ ./src/
ARG BUILD_VERSION=dev
ENV BUILD_VERSION=${BUILD_VERSION} NODE_ENV=production
# uid/gid 1993 owns existing /data PVC files (written by earlier releases); keep it so they stay writable
USER 1993:1993
EXPOSE 8080
# the base image's entrypoint is node
CMD ["main.ts"]
