FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .
ENV HOST=0.0.0.0 \
    PORT=4747 \
    DATA_DIR=/data \
    OPEN_BROWSER=0 \
    AI_MODE=api
VOLUME /data
EXPOSE 4747
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
