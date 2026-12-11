# The sandbox server (src/codemode/sandbox-server.ts): the one container on a machine in which the scripts
# of every MCP server built on this library run. It holds nothing and is given nothing: see compose.yml.
FROM node:22-bookworm-slim
RUN useradd -m -u 1006 sandbox
WORKDIR /app
COPY --chown=sandbox:sandbox package.json package-lock.json ./
# Only what runs: the engine. `dist` is committed, so nothing is built here.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --chown=sandbox:sandbox dist dist
USER sandbox
ENV NODE_ENV=production SANDBOX_PORT=8031
EXPOSE 8031
CMD ["node", "dist/codemode/sandbox-server.js"]
