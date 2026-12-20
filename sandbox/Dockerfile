FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ripgrep ca-certificates && apt-get clean
WORKDIR /opt/skillci
ARG TARGETARCH
RUN case "$TARGETARCH" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac \
 && npm install --ignore-scripts --no-audit --no-fund @opencode-ai/sdk@1.19.0 opencode-linux-${arch}@1.19.0 \
 && ln -s /opt/skillci/node_modules/opencode-linux-${arch}/bin/opencode /usr/local/bin/opencode \
 && chmod 755 /usr/local/bin/opencode \
 && OPENCODE_DISABLE_AUTOUPDATE=true opencode --version
COPY package.json ./
COPY src/sdk.ts src/tasks.ts src/capture.ts src/trace.ts src/hook.mjs ./src/
COPY sandbox/worker.mjs ./sandbox/
USER node
ENTRYPOINT ["node","sandbox/worker.mjs","--isolated"]
