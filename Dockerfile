# syntax=docker/dockerfile:1
FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend .
# Frontend privacy checks validate both deployed service-worker copies.
COPY backend/public/sw.js /app/backend/public/sw.js
RUN npm run build

FROM node:22-alpine AS backend-builder
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci
COPY backend .

# Railway is the production asset-generation backend. Vercel deploys only the
# frontend, so backend reliability is enforced in the Docker build Railway runs.
# The build fails closed if credit reservations, complete account deletion,
# bounded provider waits, Stability-only beat routing, current video routing,
# requested-duration handling, or explicit failure semantics regress.
# patch-provider-routing.mjs is a verifier: provider routing lives in source.
COPY scripts/verify-video-reliability.mjs /app/scripts/verify-video-reliability.mjs
COPY scripts/patch-provider-routing.mjs /app/scripts/patch-provider-routing.mjs
# Cross-layer contract tests read the frontend sources without executing them.
COPY frontend/src /app/frontend/src
RUN npm test \
  && npm run build \
  && node /app/scripts/patch-provider-routing.mjs \
  && node --check services/videoGenerationOrchestrator.js \
  && node /app/scripts/verify-video-reliability.mjs

COPY --from=frontend-builder /app/frontend/dist ./public
RUN npm prune --omit=dev

FROM node:22-alpine
RUN apk add --no-cache ffmpeg font-dejavu
WORKDIR /app/backend
COPY --from=backend-builder /app/backend ./
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
