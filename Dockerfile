FROM node:26-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:26-slim
WORKDIR /app
COPY --from=builder /app/node_modules ./node_modules
COPY package.json main.ts ./
COPY src/ ./src/
ARG BUILD_VERSION=dev
ENV BUILD_VERSION=${BUILD_VERSION} NODE_ENV=production
# uid/gid of the previous Deno image, so existing /data PVC files stay writable
USER 1993:1993
EXPOSE 8080
CMD ["node", "main.ts"]
