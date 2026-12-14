# syntax=docker/dockerfile:1
# One image for both processes: the API (default command) and the worker.
FROM node:26.15.0-trixie-slim AS base
WORKDIR /app

FROM base AS build
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# The only writable path. A new named volume inherits this ownership.
RUN mkdir uploads && chown node:node uploads
USER node
EXPOSE 5000
CMD ["node", "dist/server.js"]
