# facecast: your own local copy of the editor, served as static files.
#
#   docker build -t facecast .
#   docker run --rm -p 8080:8080 facecast        → http://localhost:8080/
#
# Or use the published image: docker run --rm -p 8080:8080 ghcr.io/wufferman/facecast
# Everything runs in the browser; the container only serves the files. To serve under a
# sub-path (behind a reverse proxy), build with --build-arg BASE_PATH=/facecast/.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Playwright browsers are only needed for tests.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN npm ci --no-audit --no-fund
COPY . .
ARG BASE_PATH=/
ENV BASE_PATH=$BASE_PATH
RUN npm run build

FROM nginx:1.27-alpine
# Run unprivileged, on port 8080.
RUN sed -i '/^user /d; s#^pid .*#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf \
  && rm -f /etc/nginx/conf.d/default.conf \
  && chown -R nginx:nginx /var/cache/nginx /usr/share/nginx/html
COPY docker/nginx.conf /etc/nginx/conf.d/facecast.conf
COPY --from=build --chown=nginx:nginx /app/dist /usr/share/nginx/html
USER nginx
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
LABEL org.opencontainers.image.title="facecast" \
      org.opencontainers.image.description="Put animated content on the surfaces of 3D models, in the browser" \
      org.opencontainers.image.source="https://github.com/Wufferman/facecast" \
      org.opencontainers.image.licenses="MIT"
