# Build from the repository root:
#   docker build -f server/Dockerfile -t ccem-server .
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile \
 && (if [ -d apps/mobile-web ]; then pnpm --filter @ccem/mobile-web build; fi) \
 && pnpm --filter ccem-server deploy --legacy --prod /out \
 && (if [ -d apps/mobile-web/dist ]; then mkdir -p /out/public && cp -R apps/mobile-web/dist /out/public/app; fi)

FROM node:22-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 CCEM_RELAY_DATA_DIR=/data
WORKDIR /app
COPY --from=build /out /app
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
CMD ["node", "-e", "import('./index.js').then((m) => m.startServer())"]
