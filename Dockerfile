# ---- Build stage ----
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- Runtime stage ----
FROM node:20-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# Not root: a bug that reaches the filesystem should find only what the API
# itself may write (the media volume).
RUN mkdir -p /data/media && chown -R node:node /data/media
USER node
ENV PORT=3100
EXPOSE 3100
# Liveness probe hits the public health endpoint.
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:3100/api/health || exit 1
CMD ["node", "dist/main"]
