# Built from web/ (compose.prod.yml sets the context). Adapted from PMS0.3's
# web-admin/Dockerfile; Suave's web app has no sibling imports, so its own
# folder is the whole context.

# ---- Build stage ----
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .

# Relative on purpose: one image serves every host (app., each property's
# own domain, book. hosts), and Caddy routes /api/* to the API on all of them.
# An absolute host compiled in here would send every brand's browser to one.
ARG NEXT_PUBLIC_API_BASE=/api
ENV NEXT_PUBLIC_API_BASE=$NEXT_PUBLIC_API_BASE
ARG NEXT_PUBLIC_PLATFORM_DOMAIN=suave.test
ENV NEXT_PUBLIC_PLATFORM_DOMAIN=$NEXT_PUBLIC_PLATFORM_DOMAIN
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# Fail the build, not the container, if the standalone entrypoint moved
# (experimental.outputFileTracingRoot in next.config.js pins it).
RUN test -f .next/standalone/server.js \
 || (echo "standalone layout changed — see outputFileTracingRoot in next.config.js" && find .next/standalone -maxdepth 2 && exit 1)

# ---- Runtime stage (Next.js standalone) ----
FROM node:20-alpine AS runtime
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3101
# Docker sets HOSTNAME to the container id, and Next binds to whatever
# HOSTNAME says; 0.0.0.0 makes it reachable from Caddy on the network.
ENV HOSTNAME=0.0.0.0
WORKDIR /app
RUN addgroup -S suave && adduser -S suave -G suave
COPY --from=build --chown=suave:suave /app/.next/standalone ./
COPY --from=build --chown=suave:suave /app/.next/static ./.next/static
COPY --from=build --chown=suave:suave /app/public ./public
USER suave
EXPOSE 3101
CMD ["node", "server.js"]
