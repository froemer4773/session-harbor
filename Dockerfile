# SessionHarbor als Container (ohne Claude Code, ohne tmux): die App verwaltet Hosts per SSH.
FROM node:22-bookworm AS build
WORKDIR /src
COPY . .
# .git liegt nur in dieser Stufe: die Versionsnummer ist die Anzahl der Commits.
RUN npm ci && npm run build \
 && npm ci --omit=dev -w server \
 && mkdir -p /out/server /out/web \
 && cp -a package.json version.json node_modules LICENSE THIRD_PARTY_NOTICES.md /out/ \
 && cp -a server/package.json server/dist /out/server/ \
 && cp -a web/package.json web/dist /out/web/ \
 && if [ -d server/node_modules ]; then cp -a server/node_modules /out/server/; fi

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssh-client tini ca-certificates \
 && rm -rf /var/lib/apt/lists/* && install -d -o node -g node -m 700 /data
WORKDIR /app
COPY --from=build /out .
# TRUSTED_PROXIES=none: sonst gälte das Docker-Netz als vertraut und X-Forwarded-For ließe sich fälschen.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3100 DATA_DIR=/data LOCAL_SESSIONS=0 TRUSTED_PROXIES=none
USER node
VOLUME /data
EXPOSE 3100
HEALTHCHECK CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["tini", "--"]
CMD ["node", "server/dist/index.js"]
