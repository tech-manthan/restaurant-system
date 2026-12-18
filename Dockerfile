# Parosa: one image with the API and the built web app.
FROM node:22-alpine AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps apps
RUN pnpm --filter @parosa/api build && pnpm --filter @parosa/web build
# production-only node_modules for the API
RUN pnpm --filter @parosa/api deploy --prod --legacy /out

FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 WEB_DIST=/app/web
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/package.json ./package.json
COPY --from=build /src/apps/api/dist ./dist
COPY --from=build /src/apps/api/migrations ./migrations
COPY --from=build /src/apps/web/dist ./web
# Our licence public key, fixed in the image so an environment variable can't replace it.
ARG LICENSE_PUBLIC_KEY=""
RUN if [ -n "$LICENSE_PUBLIC_KEY" ]; then echo "$LICENSE_PUBLIC_KEY" > /app/licence-public-key.txt && chmod 444 /app/licence-public-key.txt; fi
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1
CMD ["node", "dist/server.js"]
