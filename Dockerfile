FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY compat/domutils ./compat/domutils
RUN npm ci
COPY . .
RUN npm run app:build

FROM node:24-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY compat/domutils ./compat/domutils
RUN npm ci --omit=dev && npm cache clean --force && mkdir -p data && chown node:node data
COPY --from=build /app/dist/client ./dist/client
COPY --from=build /app/dist/src ./dist/src
COPY --from=build /app/dist/docs/landed-cost.js /app/dist/docs/quality.js ./dist/docs/
COPY config.example.yml vercel.json ./
COPY configs/retail-watch.yml configs/stocks-watch.yml ./configs/
COPY docs/assets/pricing-replay.csv ./docs/assets/
USER node
EXPOSE 5173
CMD ["node", "dist/src/server.js"]
