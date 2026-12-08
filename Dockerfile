FROM node:22@sha256:01b8b70140312dbece7b4b0a802eee55558165fbc2086ca3fd4dce66a5401c38

WORKDIR /app

# Install full deps (vinext/wrangler are devDependencies required by `vinext start`)
COPY package*.json ./
RUN npm ci

# Copy project and build
COPY . .
RUN test ! -e public/ledger_keys.json && test ! -e public/ledger_invoice_lookup.json && test -f .release/source-manifest.json && npm run build

ENV NODE_ENV=production
ENV WRANGLER_LOG_PATH=.wrangler/wrangler.log
EXPOSE 3000

# The built Vinext server imports Cloudflare bindings (for D1/R2).  Run the
# compiled Worker through Wrangler instead of the Vite development server or
# Node's plain ESM loader, and persist the local bindings under the mounted
# .wrangler data directory.
CMD ["npx", "wrangler", "dev", "--config", "dist/server/wrangler.json", "--ip", "0.0.0.0", "--port", "3000", "--persist-to", ".wrangler"]
