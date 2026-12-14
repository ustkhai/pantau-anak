FROM node:24-alpine

WORKDIR /app

COPY server/package*.json ./server/
RUN cd server && npm install --omit=dev

COPY server ./server
COPY android-app/build/PantauAnak.apk ./android-app/build/PantauAnak.apk

ENV PORT=3080
ENV HOST=0.0.0.0

EXPOSE 3080

CMD ["node", "server/src/index.js"]
