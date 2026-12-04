# Build the staging directory locally with scripts/build-railway-preview.mjs.
# Its contents, rather than the repository, are the Docker build context.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
COPY --chown=node:node server.mjs ./server.mjs
COPY --chown=node:node preview-tools.mjs ./preview-tools.mjs
COPY --chown=node:node public ./public
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
