FROM node:26-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Distroless: node + the app only (no shell or package manager)
FROM gcr.io/distroless/nodejs26-debian13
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
