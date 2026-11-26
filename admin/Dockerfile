FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
COPY web/package.json ./web/
COPY admin/package.json ./admin/
COPY portal/package.json ./portal/
COPY packages/platform ./packages/platform

RUN npm ci

COPY packages/platform ./packages/platform
COPY fonts ./fonts
COPY admin ./admin

WORKDIR /app/admin

ENV HOSTNAME=0.0.0.0 \
    PORT=3000 \
    WATCHPACK_POLLING=true \
    CHOKIDAR_USEPOLLING=true

EXPOSE 3000

# Webpack avoids a Turbopack next/font/google resolution bug in Next 16.2.
CMD ["npx", "next", "dev", "--hostname", "0.0.0.0", "--port", "3000", "--webpack"]
