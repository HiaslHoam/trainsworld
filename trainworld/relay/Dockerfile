FROM node:22-alpine
WORKDIR /app/relay
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY *.mjs ./
# the built game is mounted at /app/dist, the data cache at /app/data-cache, the users and their saved games at /app/data (see README.md)
ENV BIND=0.0.0.0 TW_STATIC_DIR=/app/dist TW_DATA_CACHE=/app/data-cache TW_DATA_DIR=/app/data
RUN mkdir -p /app/data-cache /app/data && chown node:node /app/data-cache /app/data
USER node
EXPOSE 8787
CMD ["node", "server.mjs"]
