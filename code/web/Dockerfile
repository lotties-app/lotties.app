# The wake word mode's speech models, one per language (pt-BR vosk-model-small-pt-0.3, 32,453,112 bytes; en
# vosk-model-small-en-us-0.15, 41,205,931 bytes; both Apache-2.0; docs/design/51-wake-word.md T2 and section 16,
# docs/DEPLOY.md "Wake word model"). Off unless WAKE_MODEL=true: off, this stage downloads nothing and the image serves
# no model. On, scripts/fetch-wake-model.mjs downloads each from its author (or the https mirrors WAKE_MODEL_URL for
# pt-BR and WAKE_MODEL_EN_URL for English) and checks the published size and MD5 and the SHA-256 pinned in
# src/handsFree/wakeModel.json and wakeModel.en.json; a missing pin, a download failure or any mismatch stops the image
# build. Its own stage, copied into nginx below and never into the Vite output: the phone apps' bundle and the service
# worker's precache never see them. Cached until the script, the pins or the arguments change.
FROM node:22-alpine AS wake-model
WORKDIR /app
ARG WAKE_MODEL=""
ARG WAKE_MODEL_URL=""
ARG WAKE_MODEL_EN_URL=""
# Next to each zip, its word list <name>-<sha12>.words.txt (scripts/wake-model-words.mjs; design 53 section 5.4).
COPY scripts/fetch-wake-model.mjs scripts/wake-model-words.mjs scripts/
COPY src/handsFree/wakeLanguages.json src/handsFree/wakeModel.json src/handsFree/wakeModel.en.json src/handsFree/
RUN mkdir -p /out \
 && if [ "$WAKE_MODEL" = "true" ]; then \
      node scripts/fetch-wake-model.mjs --out /out --language pt-BR --url "$WAKE_MODEL_URL" \
      && node scripts/fetch-wake-model.mjs --out /out --language en --url "$WAKE_MODEL_EN_URL"; \
    elif [ -n "$WAKE_MODEL" ]; then \
      echo "WAKE_MODEL must be true or empty, got: $WAKE_MODEL" >&2; exit 1; \
    fi

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
# The cry monitor is switched off unless VITE_CRY_MONITOR=true (code/web/src/cryMonitor/featureFlag.ts); off, the
# image carries no model or WASM and nothing is downloaded here.
ARG VITE_CRY_MONITOR=""
# The cry monitor's model (YAMNet yamnet.tflite, 4.1 MB, Apache-2.0) is not in the repository: download it from
# MediaPipe's model storage and check its pinned SHA-256 (docs/design/35-cry-engine.md section 4). Any failure stops
# the image build. Its own layer, before the sources: cached until the script (and so the pin) changes. The build
# context never carries a local copy (.dockerignore), and CRY_MODEL_REQUIRED=1 makes `npm run build` refuse an image
# without it while the monitor is on.
COPY scripts/fetch-cry-model.mjs scripts/fetch-cry-model.mjs
RUN if [ "$VITE_CRY_MONITOR" = "true" ]; then node scripts/fetch-cry-model.mjs; fi
COPY . .
# Public, non-secret build-time configuration baked into the SPA bundle.
# Exported as ENV so they also win over any code/web/.env* file copied into the build context.
ARG VITE_API_BASE_URL=""
ARG VITE_OIDC_AUTHORITY=""
ARG VITE_OIDC_CLIENT_ID=""
ARG VITE_OIDC_AUDIENCE=""
# Source repository link in the landing footer (AGPL source offer); empty hides the link.
ARG VITE_REPO_URL=""
# Footer "Report a problem" (http/https; empty = VITE_REPO_URL/issues/new, else a mailto: to VITE_PRIVACY_CONTACT_EMAIL,
# else hidden) and "Support Lotties" (http/https; empty hides it). docs/DEPLOY.md.
ARG VITE_ISSUES_URL=""
ARG VITE_SUPPORT_URL=""
# "Get the phone app" beta links on the landing page (http/https; each empty hides its card, step or button; all empty
# hides the section). docs/DEPLOY.md "Phone app links".
ARG VITE_TESTFLIGHT_URL=""
ARG VITE_ANDROID_TESTERS_GROUP_URL=""
ARG VITE_ANDROID_OPTIN_URL=""
ARG VITE_PLAY_STORE_URL=""
# Privacy policy contacts the owner publishes (docs/PRIVACY-OWNER-CHECKLIST.md); empty = the policy's defaults.
ARG VITE_PRIVACY_CONTROLLER_NAME=""
ARG VITE_PRIVACY_CONTACT_EMAIL=""
ARG VITE_PRIVACY_DPO=""
# The release stamped by deploy/homelab/deploy.sh, shown on the About screen (vite.config.ts, build-info.ts):
# APP_VERSION X.Y.Z (empty: "dev"), APP_COMMIT the short commit (the image build has no git checkout; empty hides
# it), APP_BUILD_TIME an ISO time (empty: the time of `npm run build`).
ARG APP_VERSION=""
ARG APP_COMMIT=""
ARG APP_BUILD_TIME=""
ENV APP_VERSION=$APP_VERSION \
    APP_COMMIT=$APP_COMMIT \
    APP_BUILD_TIME=$APP_BUILD_TIME \
    VITE_API_BASE_URL=$VITE_API_BASE_URL \
    VITE_OIDC_AUTHORITY=$VITE_OIDC_AUTHORITY \
    VITE_OIDC_CLIENT_ID=$VITE_OIDC_CLIENT_ID \
    VITE_OIDC_AUDIENCE=$VITE_OIDC_AUDIENCE \
    VITE_REPO_URL=$VITE_REPO_URL \
    VITE_ISSUES_URL=$VITE_ISSUES_URL \
    VITE_SUPPORT_URL=$VITE_SUPPORT_URL \
    VITE_TESTFLIGHT_URL=$VITE_TESTFLIGHT_URL \
    VITE_ANDROID_TESTERS_GROUP_URL=$VITE_ANDROID_TESTERS_GROUP_URL \
    VITE_ANDROID_OPTIN_URL=$VITE_ANDROID_OPTIN_URL \
    VITE_PLAY_STORE_URL=$VITE_PLAY_STORE_URL \
    VITE_PRIVACY_CONTROLLER_NAME=$VITE_PRIVACY_CONTROLLER_NAME \
    VITE_PRIVACY_CONTACT_EMAIL=$VITE_PRIVACY_CONTACT_EMAIL \
    VITE_PRIVACY_DPO=$VITE_PRIVACY_DPO \
    VITE_CRY_MONITOR=$VITE_CRY_MONITOR
RUN CRY_MODEL_REQUIRED=1 npm run build

# Non-root nginx: runs as uid 101 and listens on 8080. Works with a read-only root filesystem when /tmp (pid, temp
# files) and /etc/nginx/conf.d (where the entrypoint renders default.conf) are writable, e.g. tmpfs or emptyDir.
FROM nginxinc/nginx-unprivileged:1.27-alpine
ARG VITE_OIDC_AUTHORITY=""
# The build steps below need root; the image switches back to uid 101 at the end.
USER root
# The nginx image renders /etc/nginx/templates/*.template with envsubst at start-up into /etc/nginx/conf.d.
COPY nginx.conf /etc/nginx/templates/default.conf.template
# *.envsh files in /docker-entrypoint.d are sourced by the entrypoint (as uid 101) before envsubst runs:
#  - OIDC_ORIGIN (scheme://host[:port] of the OIDC authority) is allowed in the CSP connect-src. It defaults to the
#    origin of VITE_OIDC_AUTHORITY and can be overridden at run time.
#  - API_UPSTREAM (host:port) is where /api/ is proxied; default api:8080, the compose service.
# The file is written as root and made world-readable and executable (the entrypoint skips non-executable files).
RUN origin="$(printf '%s' "$VITE_OIDC_AUTHORITY" | sed -E 's#^(https?://[^/]+).*#\1#')" \
 && printf 'export OIDC_ORIGIN="${OIDC_ORIGIN:-%s}"\nexport API_UPSTREAM="${API_UPSTREAM:-api:8080}"\n' "$origin" \
      > /docker-entrypoint.d/10-lotties-env.envsh \
 && chmod 0755 /docker-entrypoint.d/10-lotties-env.envsh
# NGINX_ENTRYPOINT_LOCAL_RESOLVERS: the entrypoint exports NGINX_LOCAL_RESOLVERS (the nameservers of
# /etc/resolv.conf) for the `resolver` directive. NGINX_ENVSUBST_FILTER: only these variables are substituted in the
# template, so nginx's own $variables and any other environment variable are left untouched.
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 \
    NGINX_ENVSUBST_FILTER="^(OIDC_ORIGIN|API_UPSTREAM|NGINX_LOCAL_RESOLVERS)\$"
COPY --from=build /app/dist /usr/share/nginx/html
# Empty unless WAKE_MODEL=true: then each pinned model at models/wake/<name>-<first 12 hex of its SHA-256>.zip
# (src/handsFree/wakeConfig.ts wakeModelPath), served immutable by nginx.conf.
COPY --from=wake-model /out/ /usr/share/nginx/html/models/wake/
USER 101
EXPOSE 8080
