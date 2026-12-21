# Stillen – Familien-Server. Bauen und starten: siehe compose.yaml
FROM node:24-alpine
WORKDIR /app
COPY server/server.mjs ./server.mjs
COPY docs/logic.js ./logic.js
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3040 STILLEN_DATEN=/daten STILLEN_LOGIK=/app/logic.js STILLEN_PROXY=1
USER node
EXPOSE 3040
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD node -e "fetch('http://127.0.0.1:3040/gesund').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.mjs"]
