# Chromium for DeviantArt tier posts. Holds no secrets: see docs/deviantart.md.
FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/ms-playwright HOME=/tmp
COPY package.json package-lock.json ./
# The headless shell alone, not the full browser.
RUN npm ci --omit=dev \
  && npx playwright install --with-deps --only-shell chromium \
  && rm -rf /var/lib/apt/lists/* /tmp/*
COPY server.ts check.ts ./
USER node
EXPOSE 3000
CMD ["node", "server.ts"]
