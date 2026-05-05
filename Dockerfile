FROM node:20-slim

WORKDIR /app

# Install all deps (tsx is a devDependency but runs the server in production —
# this project intentionally has no compile step).
COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080

CMD ["npx", "tsx", "index.ts"]
