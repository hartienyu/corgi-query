FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/var/lib/corgi-query
WORKDIR /app
COPY --chown=node:node package.json server.mjs data-access.mjs ./
COPY --chown=node:node public ./public
COPY --chown=node:node providers ./providers
COPY --chown=node:node enrichment ./enrichment
RUN mkdir -p /var/lib/corgi-query && chown node:node /var/lib/corgi-query
USER node
EXPOSE 3000
VOLUME ["/var/lib/corgi-query"]
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
