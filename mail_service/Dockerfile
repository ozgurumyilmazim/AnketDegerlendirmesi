FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY mailer.js server.js db.js notifications.js email-log.js ./

EXPOSE 3100

CMD ["node", "server.js"]
