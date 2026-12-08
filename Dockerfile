FROM node:24-slim
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3001
EXPOSE 3001

VOLUME ["/app/data"]
CMD ["npm", "start"]
