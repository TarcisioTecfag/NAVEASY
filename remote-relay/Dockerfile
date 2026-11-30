FROM node:22-alpine
WORKDIR /app
COPY package.json server.mjs ws-core.mjs web-client.html ./
ENV NODE_ENV=production
EXPOSE 8787
CMD ["node", "server.mjs"]
