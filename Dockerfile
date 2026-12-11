FROM hsldevcom/infodevops-docker-base-images:1.1.0-24-node AS production

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

RUN apt-get -y update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -yq wget curl gnupg fontconfig fonts-liberation ca-certificates qpdf --no-install-recommends \
    && wget -q -O - https://dl-ssl.google.com/linux/linux_signing_key.pub | apt-key add - \
    && sh -c 'echo "deb [arch=amd64] https://dl.google.com/linux/chrome/deb/ stable main" >> /etc/apt/sources.list.d/google-chrome.list' \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -yq google-chrome-stable libxss1 --no-install-recommends \
    && wget -q -O azcopy_v10.tar.gz https://aka.ms/downloadazcopy-v10-linux && tar -xf azcopy_v10.tar.gz --strip-components=1 \
    && cp ./azcopy /usr/bin/ \
    && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable

ENV WORK=/opt/publisher

RUN mkdir -p ${WORK} && chown node:node ${WORK}
WORKDIR ${WORK}
USER node

COPY --chown=node:node package.json package-lock.json .npmrc ${WORK}/
RUN npm ci && npm cache clean --force

COPY --chown=node:node . ${WORK}

RUN npm run build

CMD ["sh", "-c", "node scripts/generateConfig.js && npm run ${SERVICE}"]

