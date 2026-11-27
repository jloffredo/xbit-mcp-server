# xbit-mcp-server image: HTTP mode by default, serving the portal UI at /. The
# same image runs the vault commands (db:migrate, vault:purge-inactive,
# vault:rekey) and stdio mode. Used by deploy/compose.yaml.

# The portal UI (SPEC-portal-ui U15). check:build fails the image if the
# output wouldn't fit the UI's CSP (U13).
FROM node:22-alpine AS ui-build
WORKDIR /app/portal-ui
COPY portal-ui/package.json portal-ui/package-lock.json ./
RUN npm ci --ignore-scripts
COPY portal-ui/index.html portal-ui/tsconfig.json portal-ui/vite.config.ts ./
COPY portal-ui/src ./src
COPY portal-ui/scripts ./scripts
RUN npm run build && npm run check:build

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
COPY --from=ui-build /app/portal-ui/dist ./portal-ui
ENV PORTAL_UI_DIR=/app/portal-ui
USER node
EXPOSE 3000
CMD ["node", "dist/http/main.js"]
