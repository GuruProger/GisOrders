FROM node:26-alpine AS build
WORKDIR /app
ARG VITE_VAPID_PUBLIC_KEY=
ENV VITE_VAPID_PUBLIC_KEY=$VITE_VAPID_PUBLIC_KEY
RUN npm install -g pnpm@12.5.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM nginx:1.29-alpine
# Патчи безопасности Alpine-пакетов: тег обновляется не сразу, а Trivy-гейт
# блокирует образы с fixable CVE.
RUN apk upgrade --no-cache && mkdir -p /etc/nginx/blocklists
COPY nginx-map.conf /etc/nginx/conf.d/00-proxy-maps.conf
COPY nginx-logging.conf /etc/nginx/conf.d/00-logging.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
