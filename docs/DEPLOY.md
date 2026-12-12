# Deploying Lotties

This guide is for anyone running their own copy of Lotties. `lotties.app` is only the instance the maintainers run: they are
responsible for the data on that instance and for the privacy terms published there. On your own copy you are the operator,
responsible for your data, your backups and your privacy terms (see "Privacy policy" below). The web app has a public page,
`/self-host`, that explains this and generates a `.env` and a `docker-compose.yml` from typed values in the browser
(docs/design/39-self-hosting-page.md); this guide is the reference behind it.

The stack is two containers behind your own reverse proxy (or exposed directly for testing):

```
browser --> web (nginx: SPA + security headers) --/api/--> api (.NET 10, :8080, internal only) --> PostgreSQL
```

The browser only talks to the `web` container. nginx serves the SPA and proxies `/api/` to the `api` service, so the app is same origin and needs no CORS configuration.

## Run

```bash
cp .env.example .env     # fill in the values (never commit .env)
docker compose up --build
```

The app is on `http://localhost:8080` (`WEB_PORT` changes the host port).

### External PostgreSQL (recommended)

Set `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_APP_USER`, `DB_APP_PASSWORD` to your database and run `docker compose up --build`. Create the roles and apply the schema first (see [Database roles](#database-roles)).

### Local PostgreSQL (`localdb` profile)

```bash
docker compose --profile localdb up --build
```

Set `DB_HOST=postgres` and `POSTGRES_PASSWORD` (no default; the container refuses to start without it). The container creates the database `DB_NAME` (default `lotties`) and `DB_APP_USER` (compose default `lotties_app`, but the api requires it to be set) as superuser with that password, so set `DB_APP_PASSWORD` to the same value. Data lives in the named volume `pgdata`, the port is bound to `127.0.0.1:5432` only, and the api waits for the database healthcheck. Intended for local development, not production. Since `DB_APP_USER` is the superuser here, `DB_AUTO_MIGRATE=true` lets the api create the schema at startup (see [Applying migrations](#applying-migrations)).

## Environment variables

Compose reads `.env` from the repository root.

| Variable | Used by | Required | Purpose |
|----------|---------|----------|---------|
| `DB_HOST` | api | yes | Database host (`postgres` with `localdb`) |
| `DB_PORT` | api | no (5432) | Database port |
| `DB_NAME` | api, localdb | no (`lotties`) | Database name |
| `DB_APP_USER` | api, localdb | yes | Application role |
| `DB_APP_PASSWORD` | api | yes | Application role password |
| `DB_AUTO_MIGRATE` | api | no (`false`) | `true` applies pending migrations at startup; see "Applying migrations" |
| `DB_MIGRATOR_USER`, `DB_MIGRATOR_PASSWORD` | api (only with `DB_AUTO_MIGRATE`), `dotnet ef` | no (falls back to `DB_APP_*`) | Role with DDL rights that applies migrations |
| `POSTGRES_PASSWORD` | localdb | with `localdb` | Superuser password of the local container (no default) |
| `AUTH_AUTHORITY` | api | yes | OIDC issuer URL |
| `AUTH_AUDIENCE` | api | yes | API audience access tokens must carry |
| `AUTH_ADMIN_CLIENT_ID`, `AUTH_ADMIN_CLIENT_SECRET` | api | no (both or none; one alone stops the API at start) | Keycloak service account that may delete users in the realm; with it, account deletion also removes the sign-in account (see "Account deletion", docs/KEYCLOAK-ACCOUNT-DELETION.md). Secret: keep it with the other API secrets (home lab: `deploy/homelab/.env`, Secret `lotties-secrets`) |
| `CORS_ALLOWED_ORIGINS` | api | no | Comma-separated origins. Only if the web app is served from a different origin than the API, or for the iOS/Android app (`https://localhost,capacitor://localhost`, see "Native apps (iOS/Android)") |
| `FORWARDED_HEADERS_TRUSTED_NETWORKS` | api | no (private ranges) | CIDR list of proxies whose `X-Forwarded-For`/`-Proto` are applied; see "Reverse proxy and TLS" |
| `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY`, `PUSH_VAPID_SUBJECT` | api | no (all or none) | Web Push; see "Push notifications" |
| `SILENT_PUSH_ENABLED`, `PUSH_APNS_KEY_ID`, `PUSH_APNS_TEAM_ID`, `PUSH_APNS_KEY_P8`, `PUSH_FCM_PROJECT_ID`, `PUSH_FCM_SERVICE_ACCOUNT_JSON` | api | no (`false`; per channel all or none) | Silent pushes that keep the app's widgets current; on only once privacy policy 14 is live; see "Silent pushes for the widgets" |
| `Demo__SigningKey` (home lab: `DEMO_SIGNING_KEY` in `deploy/homelab/.env`) | api | no | Try-it demo; 32+ characters, secret. Blank = demo off. Tuning: `Demo__LifetimeDays` (3), `Demo__MaxLiveAccounts` (200), `Demo__StartPermitsPerHour` (3), `Demo__CleanupMinutes` (30); see docs/design/45-try-it-demo.md |
| `CommunityAggregation__CapKey` (home lab: `COMMUNITY_CAP_KEY` in `deploy/homelab/.env`) | api | no | Community statistics cap key; base64 of 32+ random bytes, secret, never changed once used. Used only with `CommunityAggregation__ReadEvents=true` (default false); see "Community statistics" |
| `Alexa__Enabled`, `Alexa__SkillIds` | api | no (`false`) | The Alexa skill backend; see "Alexa skill" and docs/ALEXA.md |
| `Mcp__Enabled`, `Mcp__ResourceUrl`, `Mcp__Audience` | api | no (`false`) | The MCP server for AI assistants; see "MCP server" and docs/MCP.md |
| `Board__Enabled`, `Board__Mcp__Enabled` | api | no (`false`) | The internal project board (owner + AI assistant; no baby data) and its MCP endpoint for AI tools; see "Project board" and docs/KEYCLOAK-BOARD.md |
| `VoicePhrases__Enabled` | api | no (`false`) | The admin-edited voice phrase catalog; off serves the empty version 0 and closes the admin routes; see "Voice phrases" |
| `VITE_OIDC_AUTHORITY` | web build | yes | Issuer URL (same as `AUTH_AUTHORITY`); its origin is added to the CSP `connect-src` |
| `VITE_OIDC_CLIENT_ID` | web build | yes | Public SPA client id |
| `VITE_OIDC_AUDIENCE` | web build | no | Sent as the `audience` authorize parameter (Auth0) |
| `VITE_API_BASE_URL` | web build | no (empty) | Empty = same origin through nginx |
| `VITE_PUBLIC_APP_URL` | web build | no (empty) | The public web address (http/https, its origin is used) put in links people share or copy, today the invite links (`config/publicOrigin.ts`). Empty = the page's own address, right for a web build, so compose passes no value. The iOS/Android build sets it in `code/web/.env.native` (`https://lotties.app`): the app's own origin (`capacitor://localhost`, `https://localhost`) opens nothing on another device; without it the app falls back to the origin of `VITE_API_BASE_URL` |
| `VITE_REPO_URL` | web build | no (empty) | Source repository link in the landing page footer and Hub > About (http/https only; labelled "Source code on GitHub" for a github.com address); empty hides it. Set it at the public flip: it also turns on the default "Report a problem" link (`<repo>/issues/new`). See "Footer links" |
| `VITE_ISSUES_URL` | web build | no (empty) | "Report a problem" link in the footer and Hub > About (http/https only). Empty = `VITE_REPO_URL` + `/issues/new` when the repository is set, else a `mailto:` to `VITE_PRIVACY_CONTACT_EMAIL` when that is set, else hidden |
| `VITE_SUPPORT_URL` | web build | no (empty) | "Support the developer" link in the footer and Hub > About (http/https only, opens in a new tab; a link out, never a payment in the app: docs/design/43-funding-options.md); empty hides it |
| `VITE_TESTFLIGHT_URL`, `VITE_ANDROID_TESTERS_GROUP_URL`, `VITE_ANDROID_OPTIN_URL`, `VITE_PLAY_STORE_URL` | web build | no (empty) | Beta-test links of the landing page "Get the phone app" section (http/https only); each empty one hides its card, step or button, all empty hide the section. See "Phone app links" |
| `VITE_PRIVACY_CONTROLLER_NAME` | web build | before a store submission | The controller (person or company) the privacy policy names; empty = "the Lotties project maintainers". See "Privacy policy" |
| `VITE_PRIVACY_CONTACT_EMAIL` | web build | before a store submission | Contact address for privacy requests (a plain email, shown as a `mailto:` link); empty = the GitHub issue tracker and private reports |
| `VITE_PRIVACY_DPO` | web build | before a store submission | The encarregado (DPO) contact: a name, an email or both; empty = "the contact above" |
| `WAKE_MODEL` | web build | no (empty) | `true` makes the web image serve the wake word mode's speech models, pt-BR (31 MB) and English (39 MB), downloaded and verified during the image build; empty = no model, nothing downloaded; any other value stops the build. See "Wake word model" |
| `WAKE_MODEL_URL` | web build | no (empty) | An https mirror of the pt-BR file, used instead of alphacephei.com; checked against the same pin. See "Wake word model" |
| `WAKE_MODEL_EN_URL` | web build | no (empty) | An https mirror of the English file, used instead of alphacephei.com; checked against the same pin. See "Wake word model" |
| `WEB_PORT` | compose | no (8080) | Host port of the web container |
| `OIDC_ORIGIN` | web runtime | no | Overrides the CSP OIDC origin derived from `VITE_OIDC_AUTHORITY` |
| `API_UPSTREAM` | web runtime | no (`api:8080`) | `host:port` nginx proxies `/api/` to; resolved per request, so nginx starts even when it does not exist |

`VITE_*` values are compiled into the JavaScript bundle at build time and are public. Change them with `docker compose build web` (or `up --build`). Images contain no secrets; database credentials are injected as run-time environment variables.

## Identity provider

The app uses the OIDC authorization code flow with PKCE, scopes `openid profile email offline_access`, and the paths `/auth/callback` (sign-in redirect) and `/login` (post-logout redirect). `${origin}` below is the public URL of the web app, e.g. `https://baby.example.com`.

### Auth0

1. Applications, create an application of type **Single Page Application**. Its client id is `VITE_OIDC_CLIENT_ID`.
2. Allowed Callback URLs: `${origin}/auth/callback`. Allowed Logout URLs: `${origin}/login`. Allowed Web Origins and Allowed Origins (CORS): `${origin}`.
3. APIs, create an API. Its identifier is the audience (`AUTH_AUDIENCE`, `VITE_OIDC_AUDIENCE`). Enable **Allow Offline Access** on the API so `offline_access` issues refresh tokens.
4. In the application, Refresh Token Rotation: on, with a reuse interval of a few seconds and an absolute lifetime that suits you. Silent renew uses the rotating refresh token, not an iframe.
5. `AUTH_AUTHORITY` / `VITE_OIDC_AUTHORITY` is `https://YOUR_TENANT.REGION.auth0.com/` (keep the trailing slash; it must equal the token `iss`).

### Keycloak

1. Realm, Clients, create a client with client authentication **off** (public), standard flow on, PKCE method `S256`.
2. Valid redirect URIs `${origin}/auth/callback`, valid post logout redirect URIs `${origin}/login`, web origins `${origin}`.
3. Audience: add an Audience mapper (client scope) that puts the API id in `aud`; use that value as `AUTH_AUDIENCE` and `VITE_OIDC_AUDIENCE` can stay empty. Refresh tokens are issued with the `offline_access` scope (assign it as an optional or default client scope); enable "Revoke refresh token" for rotation.
4. Authority: `https://HOST/realms/REALM`.

#### Account deletion (Keycloak)

`DELETE /api/v1/me` erases the user's data in the database (docs/design/12-mobile-capacitor.md section 10). Removing the sign-in account at Keycloak needs a service account; the full steps, the test with a throwaway user and the rotation are in docs/KEYCLOAK-ACCOUNT-DELETION.md. In short: Clients, create a client `lotties-account-deletion` with client authentication **on**, only "Service accounts roles" ticked (standard flow, direct access grants off); Service account roles, assign the client role `realm-management` > `manage-users` (nothing else: Keycloak has no delete-only role); copy its secret into `AUTH_ADMIN_CLIENT_ID` / `AUTH_ADMIN_CLIENT_SECRET` (home lab: `deploy/homelab/.env`; `deploy.sh` puts both in the Secret `lotties-secrets`). The API only deletes the user whose token issuer is `AUTH_AUTHORITY`. Without them the data is still deleted, and the app says before the confirmation (`identityRemovable` in the preview) and after (`identity: not_configured`) that the sign-in account stays: remove it in the Keycloak admin console, Users. When Keycloak fails (`identity: failed`) the data is erased too, the API logs the Keycloak user id, and the user can sign in again and delete once more, or the owner deletes that user by hand.

### Authentik

1. Create an OAuth2/OpenID provider: client type **Public**, redirect URI `${origin}/auth/callback`, scope mappings `openid`, `profile`, `email` and `offline_access`, signing key set.
2. Add the provider to an application. The authority is the provider's issuer URL, `https://HOST/application/o/SLUG/`.
3. Set the audience to the client id (Authentik puts it in `aud`), and use it as `AUTH_AUDIENCE`. Post-logout redirect: `${origin}/login`.
4. Enable refresh token rotation if your version offers it; otherwise lower the refresh token validity.

### Native apps (iOS/Android)

The Capacitor shell in `code/mobile` bundles the web build and calls the production API from its own WebView origins; sign-in runs in the system browser and returns through the app's URL scheme. Only needed when the apps ship (full design: `docs/design/12-mobile-capacitor.md`):

- API: `CORS_ALLOWED_ORIGINS` also lists `https://localhost` (Android, `androidScheme: https`) and `capacitor://localhost` (iOS), e.g. `https://lotties.app,https://localhost,capacitor://localhost`. The home lab kit takes it from `deploy/homelab/.env`.
- Identity provider (same public client): valid redirect URI `app.lotties.app://auth/callback`, valid post logout redirect URI `app.lotties.app://auth/logout`, web origins `https://localhost` and `capacitor://localhost` (Keycloak answers the token and userinfo calls of the WebView with CORS for these origins).
- Native build values: `code/web/.env.native` (public, committed) plus `VITE_OIDC_CLIENT_ID` in `code/web/.env.native.local` or the shell; build with `npm --prefix code/mobile run build:web`.

## Keycloak login theme and realm

The Lotties login theme (Keycloakify) no longer lives in this repository: it is built and published by the `keycloakify-themes` repository (github.com/dev-vinicius-andrade/keycloakify-themes), one carrier image per theme in the internal registry (`<registry>/keycloak-themes/keycloak-theme-lotties:<version>`, tag `lotties-v<x.y.z>`). The Keycloak Helm release copies it into `themes/lotties` with an init container (the helmfile of the cluster owns that, `themes.yaml.gotmpl`). Pick it in the realm: Realm settings > Themes > **Login theme** = `lotties`, and turn on Localization > Internationalization with `English` and `Portuguese (Brazil)`. The theme changes no flow and no setting of the realm; keep the app client as before (public, PKCE `S256`).

A login theme runs on the page where users type passwords, on the IdP origin: treat it like auth code (no third-party scripts, fonts or analytics).

### Configure the realm (script)

`deploy/keycloak/configure-realm.sh` sets the login theme and the supported locales through the admin API, idempotent:

```bash
export KC_URL=https://auth.example.com KC_REALM=lotties.app KC_ADMIN_USER=admin KC_ADMIN_PASSWORD='...'   # from your secret store
bash deploy/keycloak/configure-realm.sh --dry-run    # prints the intended changes, writes nothing
bash deploy/keycloak/configure-realm.sh              # applies; a second run says "Nothing to do"
```

Outside `--dry-run` it refuses to run when `/admin/serverinfo` does not list the theme yet. Existing supported locales and the default locale are kept.

### Bitnami legacy images are frozen

`bitnamilegacy/keycloak` receives no updates (Bitnami moved its older images there and stopped maintaining them), so 26.0.5 gets no security fixes. A later migration to the official `quay.io/keycloak/keycloak` image is advisable and out of scope here; the directory-mode packages and carrier images work unchanged there, only the mount path changes (`/opt/keycloak/themes`).

### What was verified (local, throwaway, no cluster contact)

`deploy/verify-bitnami-local.sh` runs the real `docker.io/bitnamilegacy/keycloak:26.0.5-debian-12-r0` in podman as `br-kc-bn`: production mode (`KEYCLOAK_PRODUCTION=true`, proxy headers), `--read-only`, uid 1001, capabilities dropped, the chart's writable mounts as volumes, the theme mounted `:ro`. `verify-init-routes.sh A|C` fills the theme volume with the same commands and security context as the values files; `verify-multi.sh` checks the multi layout with two clients; `verify-bitnami-shots.mjs` (Playwright from `tests/e2e/node_modules`) writes `docs/design/screenshots/keycloak-bn-*.png`.

## Reverse proxy and TLS

Terminate TLS in front of the `web` container (Caddy, Traefik, nginx, a cloud load balancer) and forward to port 8080 of the container. The inner nginx already forwards `Host` and `X-Forwarded-*` to the API. Requirements:

- Serve the app over HTTPS only; OIDC and the service worker require a secure context (localhost excepted).
- Set `Strict-Transport-Security: max-age=31536000; includeSubDomains` at the TLS proxy. It is documented but intentionally not set in `code/web/nginx.conf`, because the container speaks plain HTTP and HSTS over HTTP is ignored (and risky to ship before HTTPS works).
- Keep the `api` service unpublished (the compose file does not map its port).
- Request bodies up to 6 MB are allowed (CSV import); do not set a lower limit on the proxy.

Client address: the API applies `X-Forwarded-For` and `X-Forwarded-Proto` (forwarded headers middleware, first in the pipeline) only when the connection comes from a trusted network, `FORWARDED_HEADERS_TRUSTED_NETWORKS` (config `ForwardedHeaders:TrustedNetworks`, comma-separated CIDR; empty or unset = `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`; loopback is always trusted; an entry that is not CIDR fails startup). Only the last `X-Forwarded-For` entry is used, the one the proxy appended, so a client cannot pick its own address. The per-address rate limit of the anonymous push action route and anything else that reads the remote address then see the client. Narrow the list (for example to the pod network) when other hosts in those ranges can reach the API directly.

The web image is `nginxinc/nginx-unprivileged` (uid 101, port 8080) and runs with a read-only root filesystem when `/tmp` and `/etc/nginx/conf.d` are writable (`emptyDir` or tmpfs with mode 0777). nginx resolves `API_UPSTREAM` per request through the nameservers of `/etc/resolv.conf` (`resolver`, no search domains), so a missing API host gives 502 on `/api/` instead of nginx refusing to start; use a name the DNS server answers as is (a compose service name or a cluster FQDN).

The response headers set by the web container are a Content-Security-Policy (`default-src 'self'`, strict `script-src 'self'` plus `'wasm-unsafe-eval'` for the cry monitor's WebAssembly (no JS eval, no inline scripts), `connect-src 'self'` plus the OIDC origin, `frame-ancestors 'none'`), `X-Content-Type-Options`, `Referrer-Policy: no-referrer` and a minimal `Permissions-Policy` (`microphone=(self)` for the opt-in cry monitor; camera, location, payment and USB off). `sw.js`, `manifest.webmanifest`, `manifest-dark.webmanifest` and `index.html` are served `no-cache` so updates are picked up; `/assets/*` is hashed and `immutable`; a missing file under `/models/` is a 404, never the app shell.

Cry monitor files (docs/design/35-cry-engine.md section 4): the cry monitor is switched off since 2026-11-28 (section 9 there). With the default `VITE_CRY_MONITOR` (empty) the image carries no model or WASM, the Dockerfile downloads nothing and the rest of this paragraph does not apply; build with `VITE_CRY_MONITOR=true` (root `.env` for compose, `--build-arg` for the image) to turn it back on. With it on, the web image carries the MediaPipe WASM (copied from the npm package by the Vite build) and the YAMNet model `models/cry/yamnet.tflite` (4.1 MB, Apache-2.0). The model is not in the repository: the web Dockerfile downloads it from MediaPipe's model storage with `node scripts/fetch-cry-model.mjs` and checks its pinned SHA-256, so the image build needs outbound HTTPS to `storage.googleapis.com` and stops with a clear message when the download or the checksum fails (the build then runs with `CRY_MODEL_REQUIRED=1`). A local `npm run build` without the file only warns; the app works and only the cry monitor reports `model_missing`. A reverse proxy in front must pass `/models/` through like any other static path.

### Wake word model

The experimental wake word mode of the phone apps (docs/design/51-wake-word.md; the app side is not built yet) listens
with a Vosk speech model by Alpha Cephei, one per language (`src/handsFree/wakeLanguages.json`): for "lótis" in pt-BR
`vosk-model-small-pt-0.3` (Apache-2.0, 32,453,112 bytes), for "Lotties" in English `vosk-model-small-en-us-0.15`
(Apache-2.0, 41,205,931 bytes; design 51 section 16). The apps never bundle them: they download the model of the
person's language from the Lotties server only when someone turns the mode on (design 51 Q10), so the web image is what
serves them.

- **Off by default.** With `WAKE_MODEL` empty (compose, `--build-arg`, `deploy/homelab/.env`) the image serves no model
  and its build downloads nothing; a self-hosted server without it simply has no wake word model to offer. `WAKE_MODEL=true`
  turns both on; any other value stops the build (the home lab script also accepts `false`).
- **Pinned, fail closed.** `src/handsFree/wakeModel.json` (pt-BR) and `src/handsFree/wakeModel.en.json` (English) hold
  the upstream URL, the size and MD5 that Alpha Cephei publishes (`https://alphacephei.com/vosk/models/model-list.json`;
  they publish no SHA-256) and the SHA-256 Lotties pins. Each pin comes from the `Wake model check` workflow, which
  downloads the file, checks the published size and MD5, and prints the SHA-256 it computed. With `WAKE_MODEL=true` the
  Dockerfile's `wake-model` stage runs `node scripts/fetch-wake-model.mjs --out /out --language pt-BR` and then
  `--language en`, which refuse an unpinned model and stop the build on a download failure or on any size, MD5 or
  SHA-256 mismatch. The files are never in the repository and never in the build context.
- **Outside the app bundle.** The stage is separate from the Vite build and its output is copied straight into nginx at
  `/usr/share/nginx/html/models/wake/`, so `code/web/dist` (which the phone apps ship) never contains them and the
  service worker never precaches them (they are not in the build output, and `models/**` is in `globIgnores` anyway).
- **Served paths and headers.** `/models/wake/<model name>-<first 12 hex digits of its SHA-256>.zip` (`wakeModelPath`
  in `src/handsFree/wakeConfig.ts`; with today's pins `vosk-model-small-pt-0.3-6e1ce909032e.zip` and
  `vosk-model-small-en-us-0.15-30f26242c4eb.zip`): a new pin is a new path, so nginx serves each
  `Cache-Control: public, max-age=31536000, immutable`, as `application/zip`, with an ETag, with byte ranges (a phone
  can resume a download) and without gzip. A missing file is a 404 (the `/models/` block), never the app shell. A
  reverse proxy or CDN in front must pass `/models/` through and keep `Range` requests working.
- **When alphacephei.com is down.** Only a build with `WAKE_MODEL=true` and a cold cache needs it (the stage is cached
  until the script, the pins or the arguments change). The build then fails with the reason; either build again later,
  build with `WAKE_MODEL` empty (the mode then has no model to download, nothing else changes), or set `WAKE_MODEL_URL`
  (pt-BR) and `WAKE_MODEL_EN_URL` (English) to https mirrors of the same files (each must match its size, MD5 and
  SHA-256).
- **Image size.** About 70 MB more in one layer (32,453,112 + 41,205,931 bytes; a zip does not compress further).
  Nothing changes with `WAKE_MODEL` empty.
- **Home lab.** `deploy/homelab/deploy.sh` passes `WAKE_MODEL`, `WAKE_MODEL_URL` and `WAKE_MODEL_EN_URL` from
  `deploy/homelab/.env`; `WAKE_MODEL=true` is part of the web image tag, so turning it on rebuilds the web image once
  (leaving it off keeps the tags images had before this setting existed); the mirrors are not part of the tag.
- **Changing a pin or the wake words.** Edit a pin or a wake config (`src/handsFree/wakeConfig.json`,
  `src/handsFree/wakeConfig.en.json`) in a pull request: the `Wake model check` workflow runs, verifies every file and
  fails on any wake spelling, `[unk]` handling, distractor, yes/no or command grammar word that is not in its model's
  vocabulary, printing every miss.
- **Privacy.** Downloading a file is an ordinary static request to the web container, logged like any other (design
  33 row 18); no account, baby or device data goes with it, and it reaches no one but the reverse proxy every request
  already passes through (Cloudflare on lotties.app): Alpha Cephei is contacted only by the image build.

## Home lab (Kubernetes + Traefik)

`deploy/homelab/` deploys the two images to the home lab cluster (namespace `lotties-app-production`; the kube context, registry, ingress class, cluster issuer and pull Secret are required settings in the gitignored `deploy/homelab/.env`, never in the repository, and the script stops when one is missing): one Helm chart for the API and the web releases, an Ingress on the external Traefik for `https://lotties.app` (`/api` to the API, the rest to the web app, certificate from cert-manager), the Secret `lotties-secrets` built from `deploy/homelab/.env`, and `DRY_RUN=1` to see the plan without changing anything. Settings, prerequisites (registry project, pull Secret, Keycloak client settings), secrets rotation, migrations, verification and rollback: [deploy/homelab/README.md](../deploy/homelab/README.md).

### Versions

Every run of `deploy/homelab/deploy.sh` that builds an image is a release `vX.Y.Z` (the next patch after the git and
registry tags, or `VERSION`). The number is chosen **before** the builds (which images need a build is known first:
the source tag is not in the registry, or `FORCE_BUILD=1`, or a fixed `TAG`), so each image built in the run carries
it as build arguments, the same three for both:

| Build arg | Value | Web (code/web/Dockerfile -> ENV -> vite.config.ts / build-info.ts) | API (code/api/Dockerfile runtime stage -> ENV) |
| --- | --- | --- | --- |
| `APP_VERSION` | `X.Y.Z` (no v); empty without a release (a fixed `TAG` and no `VERSION`) | `__APP_VERSION__`, `dev` when empty | `GET /api/v1/version` `version`, `dev` when empty |
| `APP_COMMIT` | `git rev-parse --short=12 HEAD` of the checkout | `__APP_COMMIT__` | `commit` |
| `APP_BUILD_TIME` | UTC ISO time of the run | `__APP_BUILT_AT__` | `builtAt` |

The web app shows its own and the server's version in Hub > App > About and a short `v0.1.38` line in Settings, the
Hub, the landing footer, `/credits`, `/privacy` and the doctor's account menu. A local `npm run build` or `vite dev`
has no `APP_VERSION` and shows `dev` (the commit still comes from git).

**The version is never part of an image tag.** Tags stay `src-<hash>` of the git file list of each image's sources
(plus the web `VITE_*` values): the release number, the commit and the build time are left out on purpose, so a new
release does not rebuild or restart an unchanged image. The consequence: an image that is not rebuilt keeps the
release that built it. After a release that changed only the web app, About shows for example app v0.1.39 and server
v0.1.38; that is correct (the API did not change), and About adds only the neutral note "The server was updated
separately". The update hint ("An update is available" with Reload) never comes from comparing versions or commits: it
appears only when the service worker has a new app version installed and waiting (`pwa/updateStore.ts`, the same
signal as Hub > Check for updates). The `v0.1.39` and `latest` registry tags still point at both images of the
release. `deploy.test.sh` checks that both images get the release and that the tags do not depend on it.

To have both images carry the same release (one number in About), rebuild both in the release: `FORCE_BUILD=1
./deploy/homelab/deploy.sh`. Nothing else changes: the `src-<hash>` tags stay the same (they are pushed again with the
new stamp) and the pods restart.

Other ways to build the images (podman by hand, CI) pass the same three `--build-arg`s; without them the app and the
API say `dev`. The iOS/Android build (`npm --prefix code/mobile run build:web`) also needs `APP_VERSION` in its
environment to show a release instead of `dev`.

## Runtime

The API runs on .NET 10 (LTS) since October 2026; before, .NET 8 (end of support 2026-11-10). What changed and why:
[docs/design/37-dotnet10-upgrade.md](design/37-dotnet10-upgrade.md).

- **Images:** built on `mcr.microsoft.com/dotnet/sdk:10.0`, run on `mcr.microsoft.com/dotnet/aspnet:10.0`. That image is
  Ubuntu 24.04 (noble) since .NET 10 (the 8.0 one was Debian 12). It still carries what the API needs: `tzdata` (plus
  `tzdata-legacy`) for the IANA time zones of reminders and quiet hours, ICU (globalization is not invariant), `bash`,
  `head` and `grep` for the HEALTHCHECK, and the non-root user `app` with UID 1654 (the chart's `runAsUser`). The API
  listens on 8080 as before (`ASPNETCORE_URLS` in the Dockerfile wins over the image's `ASPNETCORE_HTTP_PORTS=8080`). No
  `DOTNET_*` variable, ReadyToRun, trimming or self-contained publish is used. The `src-<hash>` tag of `lotties-api`
  changes, so the next `deploy.sh` run rebuilds the API image.
- **Database:** EF Core 10 and Npgsql 10; no new migration, and `dotnet ef migrations script --idempotent` gives the same
  SQL as with EF Core 8 (only the `product_version` written into new `__EFMigrationsHistory` rows becomes `10.0.13`).
  `dotnet ef` is `dotnet-ef` 10.0.13 from the tool manifest (`dotnet tool restore`; needs .NET 10 on the machine that
  applies migrations). Since EF Core 9 `dotnet ef database update` and `DB_AUTO_MIGRATE` also take
  `LOCK TABLE "__EFMigrationsHistory" IN ACCESS EXCLUSIVE MODE` while migrating (the migrator role owns that table, see
  `docs/sql/grant-migrator-role.sql`) and refuse to run when the model has changes without a migration (a test keeps it
  that way).
- **Connections:** GSS encryption stays off in the connection string built from `DB_*` (Npgsql 10 would try it first);
  Npgsql 9+ closes pooled connections older than an hour (`Connection Lifetime` now defaults to 3600 s; it was unlimited).
- **Rollback:** `helm rollback lotties-api [REVISION]` (deploy/homelab/README.md "Roll back") goes back to the .NET 8
  image, which stays in the registry under its old `src-<hash>` tag. The schema is the same for both, so no database step is
  needed; a migration added later with EF Core 10 records `10.0.13` as its product version, which EF Core 8 ignores.

## Push notifications

Optional, self-hosted Web Push (VAPID, RFC 8291). There is no third-party push vendor: the API sends dose-due and nap-window reminders (and Settings test sends) straight to the browser push services (FCM, Mozilla, Apple, Windows). Contract: `docs/SPEC.md` section "Push notifications".

### Enabling it

Push is on only when all three VAPID values are set; with none set the feature is off (`GET /api/v1/push/config` returns `enabled: false`, the web hides it, other push routes answer 409 `push_not_configured`). Setting only some of them, a key pair that does not match, or a bad subject fails startup.

| Variable / config key | Required | Purpose |
|----------|---------|---------|
| `PUSH_VAPID_PUBLIC_KEY` (`Push:Vapid:PublicKey`) | for push | Public key, base64url uncompressed P-256 (public, sent to browsers) |
| `PUSH_VAPID_PRIVATE_KEY` (`Push:Vapid:PrivateKey`) | for push | Private key, base64url. Secret: never commit or log it |
| `PUSH_VAPID_SUBJECT` (`Push:Vapid:Subject`) | for push | Operator contact, `mailto:you@example.com` or an `https:` URL |
| `Push__SchedulerEnabled` (`Push:SchedulerEnabled`) | no (`true`) | Runs the background reminder scheduler in this instance |
| `Push__TickSeconds` (`Push:TickSeconds`) | no (60) | Scheduler polling interval, 15 to 300 seconds |
| `Push__AllowedEndpointHosts__0..n` (`Push:AllowedEndpointHosts`) | no | Push service hosts the API may POST to (SSRF guard); empty = the built-in list in SPEC |
| `Push__MaxSubscriptionsPerUser` | no (10) | Active devices per user |
| `Push__SendTimeoutSeconds` | no (10) | HTTP timeout of one send |
| `Push__MaxConcurrentSends` | no (8) | Parallel sends per tick |

Only the three `PUSH_VAPID_*` names are flat aliases; the other settings use the standard .NET `Section__Key` environment form.

### Generating VAPID keys

```sh
dotnet Lotties.Api.dll --generate-vapid-keys      # published API
dotnet run --project code/api/src/Lotties.Api -- --generate-vapid-keys   # from source
```

It prints `PUSH_VAPID_PUBLIC_KEY=...` and `PUSH_VAPID_PRIVATE_KEY=...` to stdout and exits; it writes no file. Generate once per deployment and keep the pair: changing it invalidates every existing browser subscription (users must re-enable notifications on each device).

Keep the values in the gitignored root `.env` or a secret store, never in the repository. The compose `api` service must pass them through, e.g. add to its `environment:`:

```yaml
      PUSH_VAPID_PUBLIC_KEY: ${PUSH_VAPID_PUBLIC_KEY:-}
      PUSH_VAPID_PRIVATE_KEY: ${PUSH_VAPID_PRIVATE_KEY:-}
      PUSH_VAPID_SUBJECT: ${PUSH_VAPID_SUBJECT:-}
```

Kubernetes (placeholders only; create the real secret out of band, e.g. `kubectl create secret generic baby-routine-push --from-literal=...`):

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: baby-routine-push
type: Opaque
stringData:
  PUSH_VAPID_PUBLIC_KEY: "<public-key>"
  PUSH_VAPID_PRIVATE_KEY: "<private-key>"
  PUSH_VAPID_SUBJECT: "mailto:<operator@example.com>"
---
# in the API Deployment container spec:
#   envFrom:
#     - secretRef:
#         name: baby-routine-push
```

### Database

Apply the `PushNotifications` migration (`20261021182304_PushNotifications`) as the migrator role (see [Applying migrations](#applying-migrations)). It adds `push_subscriptions`, `user_notification_settings`, `baby_notification_preferences`, `notification_deliveries`, `notification_actions` and `job_leases`. Then make sure the app role can use them: if you set `ALTER DEFAULT PRIVILEGES` for the migrator (see "Database roles" and `docs/sql/grant-app-role.sql`) nothing else is needed; otherwise re-run the `GRANT ... ON ALL TABLES` / `ON ALL SEQUENCES` lines after the migration.

### Requirements and behaviour

- HTTPS is mandatory (service workers and the Push API need a secure context; localhost excepted).
- iOS/iPadOS (16.4+): push works only after the user adds the app to the home screen and opens it from there; in a Safari tab the option is unavailable.
- Single or multiple API instances: the scheduler takes a database lease (`job_leases`, valid for two ticks) so only one instance sends per tick; the others idle and take over if the holder stops. Claims are idempotent, so a duplicate reminder is not sent. You may set `Push__SchedulerEnabled=false` on instances that should never schedule; at least one must keep it on.
- Reverse proxy: nothing push-specific inbound. The anonymous `POST /api/v1/push/deliveries/{id}/actions` (notification snooze/dismiss from the service worker) must reach the API like any other `/api/` route. Outbound, the API needs HTTPS (443) egress to the push service hosts; an egress proxy or firewall must allow them. `sw.js` must stay `no-cache` (already set by `code/web/nginx.conf`).

### Verifying

1. Signed in, `GET /api/v1/push/config` returns `{"enabled": true, "publicKey": "..."}`.
2. In the app, Settings, Notifications: enable notifications on this device, then use the test send; the result shows `sent` per device and a notification appears.
3. API logs show the scheduler ticking (no endpoints, keys or payloads are logged).

### Troubleshooting

- Startup fails mentioning VAPID: one or two variables set, keys swapped or from different pairs, or subject not `mailto:`/`https:`. Set all three from one generated pair.
- `enabled: false`: the variables do not reach the API container (check the compose `environment:` / `envFrom`).
- 422 `push_endpoint_not_allowed` on subscribe: the browser's push host is not in `Push:AllowedEndpointHosts`.
- Test send `gone`: the browser dropped the subscription (or keys were rotated); re-enable on the device. `failed`: outbound network or push service error.
- Database errors on push routes (permission denied): the app role lacks grants on the new tables, see Database above.
- No reminders but test works: the user has no time zone saved (open Settings once), quiet hours, per-baby reminders off, or the scheduler disabled on every instance.

## Silent pushes for the widgets

Content-free APNs/FCM pushes that tell the family's other phones that a baby's records changed, so the app syncs and
its home-screen widgets update (docs/design/37b-widget-silent-push.md). **Off by default, and it stays off in production
until privacy policy 14 (2026-11-12, the iOS and Android apps) is deployed and live at `/privacy`** (docs/design/37b
section 11); the policy names Apple APNs and Google FCM. Needs migration
`SilentPushDevices` (table `silent_push_devices`; back up before deploying it). While off, `POST /api/v1/push/devices`
answers 409 `silent_push_not_configured` and nothing is queued or sent, and `GET /api/v1/push/silent/status` answers
`{"enabled": false}`, so the apps never ask the phone for a push token (no contact with Apple or Google; design 37b
section 5.4).

| Config key (env) | Default | Purpose |
|----------|---------|---------|
| `SilentPush__Enabled` (`SILENT_PUSH_ENABLED`) | `false` | Master switch; on needs at least one channel below, else startup fails |
| `SilentPush__Apns__KeyId`, `__TeamId`, `__PrivateKey` (`PUSH_APNS_KEY_ID`, `PUSH_APNS_TEAM_ID`, `PUSH_APNS_KEY_P8`) | empty | The APNs auth key (`.p8` text or its base64) and its ids. Secret. All or none |
| `SilentPush__Apns__BundleId` (`PUSH_APNS_BUNDLE_ID`) | `app.lotties.app` | The `apns-topic` |
| `SilentPush__Fcm__ProjectId`, `__ServiceAccountJson` (`PUSH_FCM_PROJECT_ID`, `PUSH_FCM_SERVICE_ACCOUNT_JSON`) | empty | Firebase project and a service-account key (JSON or its base64; its `token_uri` must be Google's). Secret. Both or none |
| `SilentPush__DebounceSeconds`, `__MinIntervalSeconds` | `20`, `300` | A burst of changes to one baby is one push, at most one push per baby per interval |
| `SilentPush__FcmPriority` | `normal` | `high` wakes a sleeping Android phone (FCM may deprioritize it) |
| `SilentPush__MaxDevicesPerUser`, `__WorkerTickSeconds`, `__SendTimeoutSeconds`, `__MaxConcurrentSends` | `10`, `5`, `10`, `8` | Limits |

Egress: `api.push.apple.com` (HTTP/2), `api.sandbox.push.apple.com`, `fcm.googleapis.com`, `oauth2.googleapis.com`
over HTTPS. Keys and tokens are never logged (the senders' HTTP clients have no request logging). `deploy/homelab/deploy.sh`
passes them: the `PUSH_APNS_*` and `PUSH_FCM_*` values from `deploy/homelab/.env` go only to the Secret `lotties-secrets`
(a key left out keeps the Secret's value, an empty one removes it; one line each, so give the `.p8` and the JSON as
base64), and `SILENT_PUSH_ENABLED` is a plain value that defaults to `false` on every run without it. The run stops on a
half-set channel, or on `SILENT_PUSH_ENABLED=true` without a complete channel. One API instance coalesces its own writes; with several, a change may cause one
extra push.

## Address lookup

The provider sheet's "Find address" calls `GET /api/v1/address/lookup` (Brazilian CEP: BrasilAPI, then ViaCEP) and `GET /api/v1/address/search` (OpenStreetMap Nominatim). The API is the proxy, so the browser calls no third party and the CSP is unchanged. No keys or accounts. Only the CEP digits or the search text the user typed leave the server (plus an identifying `User-Agent`); the typed text is never logged. Design: docs/design/23-address-lookup.md.

| Config key (env) | Default | Purpose |
|----------|---------|---------|
| `AddressLookup__Enabled` | `true` | `false` turns the feature off: the routes answer 503 `address_lookup_disabled` and nothing is called |
| `AddressLookup__ContactEmail` | empty | Operator e-mail added to the `User-Agent` (`Lotties-baby-tracker/1.0 (+repo; you@example.com)`), as the Nominatim policy asks; set it |
| `AddressLookup__BrasilApiBaseUrl`, `__ViaCepBaseUrl`, `__NominatimBaseUrl` | `https://brasilapi.com.br`, `https://viacep.com.br`, `https://nominatim.openstreetmap.org` | Upstream bases (absolute http(s), no query). Point `NominatimBaseUrl` at your own instance for more than light use: the public one allows 1 request per second and may block abuse |
| `AddressLookup__TimeoutSeconds` | `5` | Timeout of each upstream call (also how long a search waits for its Nominatim slot) |
| `AddressLookup__CepCacheMinutes`, `__SearchCacheMinutes` | `1440`, `60` | In-memory cache lifetime of CEP answers (not found included) and search answers |
| `AddressLookup__CacheMaxEntries` | `1000` | Cached answers per kind; emptied when full |
| `AddressLookup__NominatimMinIntervalMilliseconds` | `1100` | Least time between two Nominatim requests of this server (0 only for a private instance) |
| `RequestLimits__AddressLookupPermitsPerMinute` | `20` | Lookups per user per minute (both routes; 429 `rate_limited`) |

Invalid values fail startup. Egress: the API pod must reach `brasilapi.com.br`, `viacep.com.br` and `nominatim.openstreetmap.org` over HTTPS (or your replacements); if it cannot, the feature answers 502 and the address field stays manual. Keep the log level of `System.Net.Http.HttpClient.AddressLookup` at `None` (set in `appsettings.json`: a higher level would print request URLs, i.e. the typed text). A reverse proxy's access log may record the query string of `/api/v1/address/*`; exclude that path from the log if you do not want it kept.

## Alexa skill

`POST /api/v1/alexa` is the backend of the Lotties Alexa custom skill (docs/design/32-assistants.md); the owner's setup
(developer console, Keycloak account-linking client, certification) is [docs/ALEXA.md](ALEXA.md). Off by default: the
route answers 404. It needs migration `VoiceAssistants` (table `user_assistant_settings`). No secret is configured
here: the account-linking client secret lives only in Keycloak and the Alexa console.

| Config key (env) | Default | Purpose |
|----------|---------|---------|
| `Alexa__Enabled` | `false` | `true` answers Alexa requests (startup fails without a valid skill id) |
| `Alexa__SkillIds` | empty | Skill ids (`amzn1.ask.skill.<uuid>`) whose requests are answered: one comma-separated value, or `Alexa__SkillIds__0`, `__1`, ... |
| `Alexa__CertCacheMinutes` | `60` | How long Amazon's downloaded signing certificate chain is reused (1-1440; never past its expiry) |
| `Alexa__CertDownloadTimeoutSeconds` | `5` | Timeout of that download (1-30) |
| `Alexa__CertMaxBytes` | `65536` | Largest certificate chain accepted (1024-1048576) |
| `Alexa__MaxRequestBodyBytes` | `131072` | Largest request body (1024-1048576; larger is 413) |
| `RequestLimits__AssistantPermitsPerMinute` | `30` | Voice commands per linked user per minute (over it the skill says to try again) |

Egress: the API pod must reach `https://s3.amazonaws.com` (path `/echo.api/...`, Amazon's request-signing certificate);
nothing else of Amazon is called. Access tokens from account linking are validated with `AUTH_AUTHORITY` /
`AUTH_AUDIENCE` like every other token, so the Keycloak client of the skill needs the same `lotties-api` audience mapper
as the SPA client. Logs carry the intent name, the result code and the correlation id only.

## MCP server

`POST /api/v1/mcp` is a remote MCP server for AI assistants such as Claude (docs/design/32-assistants.md section 9); the
owner's setup (Keycloak client scopes `lotties.read`/`lotties.write` with consent texts, the audience mapper, the AI
clients, Claude, the MCP Inspector, revoking) is [docs/MCP.md](MCP.md). Off by default: every MCP route, the protected
resource metadata included, answers 404. No migration and no secret: the API only validates the tokens Keycloak issues to
the AI clients.

| Config key (env) | Default | Purpose |
|----------|---------|---------|
| `Mcp__Enabled` | `false` | `true` serves the MCP endpoint and its OAuth metadata (startup fails without `AUTH_AUTHORITY`) |
| `Mcp__ResourceUrl` | empty (derived from the request) | The canonical MCP URL, e.g. `https://lotties.app/api/v1/mcp`: the metadata's `resource`, the URL Settings shows (absolute http(s), no query or fragment) |
| `Mcp__Audience` | `lotties-mcp` | The `aud` MCP tokens must carry (Keycloak's audience mapper on the two client scopes; docs/MCP.md recommends the MCP URL). Must differ from `AUTH_AUDIENCE` (startup fails otherwise) |
| `Mcp__AllowedOrigins` | empty | Browser origins allowed to call the endpoint (comma-separated, or `__0`, `__1`, ...); any other `Origin` is 403. Server-side clients send none; set it only for a browser-based test client |
| `Mcp__MaxRequestBodyBytes` | `65536` | Largest request body (1024-1048576; larger is 413) |
| `RequestLimits__AssistantPermitsPerMinute` | `30` | Tool calls (and voice commands) per user per minute; over it a tool answers `rate_limited` |

The ingress sends `/.well-known/oauth-protected-resource` (RFC 9728, with the path-suffixed
`/.well-known/oauth-protected-resource/api/v1/mcp`) to the API next to `/api` (deploy/homelab/manifests/ingress.yaml);
another reverse proxy needs the same route. Keycloak must be reachable from the AI provider's servers (Anthropic publishes
its egress range). Logs carry the tool name, the result code and the correlation id only; the SDK's own log categories
(`ModelContextProtocol*`) are kept at Warning in code.

## Project board

`/api/v1/board` is the internal project board (docs/design/36-project-board.md): tasks, gaps, decisions, questions,
risks, notes and memories that the owner and the AI assistant track together. It holds **no baby data**, calls no third
party and lives in the same database (and the same `pg_dump` backups). Off by default: every route answers 404. It needs
migration `ProjectBoard` (tables `board_topics` with ten seeded topics, `board_items`, `board_item_events`,
`board_api_keys`). No secret is configured: people get in with Keycloak realm roles, tools with board API keys that a
board admin creates in the app (only their SHA-256 is stored). The owner's steps (the three realm roles, the
`realm_access.roles` mapper of the `roles` client scope, assigning roles, the first API key with `curl`, revoking) are in
[docs/KEYCLOAK-BOARD.md](KEYCLOAK-BOARD.md).

| Config key (env) | Default | Purpose |
|----------|---------|---------|
| `Board__Enabled` | `false` | `true` serves the board routes (the home lab kit does not set it: add it under `env:` in `deploy/homelab/values/api.yaml`) |
| `Board__Mcp__Enabled` | `false` | `true` (with `Board__Enabled=true`) serves the board's MCP endpoint `POST /api/v1/board/mcp` for AI tools such as Claude Code (board API key or a Keycloak token with a board role; docs/KEYCLOAK-BOARD.md section 8). Off, or with the board off, it is 404 |
| `Board__Mcp__AllowedOrigins` | empty | Browser origins allowed to call the board MCP endpoint (comma-separated, or `__0`, `__1`, ...); any other `Origin` is 403. Claude Code and the Inspector's proxy send none; set it only for a browser-based test client. A value that is not an absolute http(s) origin fails startup |
| `RequestLimits__BoardPermitsPerMinute` | `120` | Board requests (REST calls and MCP messages together) per user or per API key per minute (the global 300 per user still applies) |
| `RequestLimits__BoardMaxRequestBodyBytes` | `262144` | Largest board request body, MCP messages included (413 above) |
| `RequestLimits__BoardBulkMaxRequestBodyBytes` | `4194304` | Largest bulk import body (`POST /board/items/bulk`, up to 100 items) |

Keycloak in short: **Realm roles > Create role** `lotties-board-reader`, `lotties-board-writer`, `lotties-board-admin`;
**Client scopes > roles > Mappers > realm roles** with Token Claim Name `realm_access.roles` and "Add to access token" on
(Keycloak's default), the `roles` scope a Default scope of the web app's client; **Users > the person > Role mapping >
Assign role** (Filter by realm roles). Then an admin creates a key (`POST /api/v1/board/keys`, the secret is shown once)
and the assistant sends it as `X-Board-Key` or `Authorization: Bearer lbk_...`:

```bash
curl -s https://lotties.app/api/v1/board/summary -H "X-Board-Key: $LOTTIES_BOARD_KEY"
```

Logs carry item and key ids, the actor kind and result codes only (never a secret, a title or a body). CORS is the app's
(no board-specific origin).

## Voice phrases

`/api/v1/voice-phrases` serves one global list of extra spoken phrases (synonyms of existing voice commands) that an
admin edits, checks and publishes (docs/design/53-voice-synonym-catalog.md; contract in its section 3.6). It holds
**no baby data** and calls no third party. The phone apps of a hands-free or wake word build read
`GET /api/v1/voice-phrases?schema=1` (any signed-in person, cached an hour) and check every phrase again before using it;
the web app does not fetch it. The admin screen is `/admin/voice-phrases` on the web (online only, shown in the Hub only
to a holder of the role); it and the admin routes `/api/v1/voice-phrases/admin/*` need the Keycloak realm role
`lotties-voice-admin`.
It needs migration `AddVoicePhrases` (tables `voice_phrase_entries`, `voice_phrase_versions`, `voice_phrase_changes`):
take the `pg_dump` backup first and apply it as in "Applying migrations". No secret is configured.

| Config key (env) | Default | Purpose |
|----------|---------|---------|
| `VoicePhrases__Enabled` | `false` | `true` serves the published version and opens the admin routes. Off, `GET /voice-phrases` answers the empty version 0 (no phrase reaches a phone) and every admin route is 404. The home lab kit turns it on under `env:` in `deploy/homelab/values/api.yaml` |

The rules the server checks phrases against (`code/api/data/voice-phrase-rules.json`, generated from the web sources) are
embedded in the API and checked at startup: a broken file stops the API.

Owner's steps in Keycloak (realm `lotties.app`), once, before turning it on:

1. **Realm roles > Create role** `lotties-voice-admin`. Do not add it to the realm's default roles.
2. The role reaches the API the same way as the board roles: the `realm_access.roles` mapper of the `roles` client scope
   (docs/KEYCLOAK-BOARD.md has the screens). Nothing else to map.
3. **Users > the person > Role mapping > Assign role** (Filter by realm roles) `lotties-voice-admin`, only to the people
   who edit the phrases.
4. Require a second factor for them: **Users > the person > Required user actions > Configure OTP**. At the next sign-in
   they enrol an authenticator app; the default browser flow's "Conditional OTP" then asks for the code at every
   sign-in of a user who has one.

The role name is exact and case-sensitive. Board API keys never carry it. When an admin deletes her account, the phrases,
versions and audit entries stay (they are global), without her id. Emergency off: republish version 0
(`POST /api/v1/voice-phrases/admin/versions/0/republish`), or set `VoicePhrases__Enabled=false` (no admin action
needed); phones apply it at their next revalidation, within an hour while online.

## Community statistics

The community statistics job (docs/design/34-community-insights.md sections 5 and 5.3) runs inside the API behind
`CommunityInsights__Enabled` and `CommunityAggregation__Enabled`. A third switch, `CommunityAggregation__ReadEvents`, decides
whether it reads opted-in babies' events and publishes a release with statistics. **It is off by default and no file in this
repository turns it on**: turn it on only in the same deploy as the privacy policy that describes community insights as active
(task T9). While it is off the job reads no event or other data-plane table and writes at most one placeholder release per quarter.

| Config key (env) | Default | Purpose |
|----------|---------|---------|
| `CommunityAggregation__ReadEvents` | `false` | `true` reads events and publishes statistics (needs the cap key; add it under `env:` in `deploy/homelab/values/api.yaml` with the policy change, never before) |
| `CommunityAggregation__CapKey` | none | Secret. Base64 of at least 32 random bytes: the key of the per-baby day and cell caps. With reading on and the key missing, not base64 or shorter, a run reads nothing and publishes nothing (the log says which, never the key) |
| `CommunityAggregation__MaxBabiesPerRun` | `0` | Most eligible babies a run reads (0 = no limit); above it a run reads and publishes nothing rather than a release over part of the population |

**Creating the cap key (once).** On the operator's machine, never in the app:

```bash
openssl rand -base64 32
```

Put the output in `deploy/homelab/.env` as `COMMUNITY_CAP_KEY=...` and deploy: `deploy.sh` checks it (base64 of at least 32
bytes, otherwise the run stops before changing anything), stores it in the Secret `lotties-secrets` and the chart maps it to
`CommunityAggregation__CapKey` (optional: without it the pod starts as before). A later deploy without the variable keeps the
Secret's value. Other hosts: give the API the environment variable `CommunityAggregation__CapKey` from your secret store.

**Never change or lose it once a release used it.** Each baby's capped days and cells are picked by a keyed hash of the key, her
id and the day: the same key picks the same days on every run, which is what makes a rerun give the same release and keeps
two releases from drawing two different samples of the same history (the tummy time and crying statistics re-read a baby's
whole history every quarter, so a new key would let a comparison of two releases learn more about each baby). Keep a copy with
the other operator secrets. If it leaks, the published numbers are not exposed (it is not an encryption key), but the day
picks become predictable: replace it and write down when, since releases from then on use a new sample.

## Privacy policy

The public policy is the web route `/privacy` (https://lotties.app/privacy for the maintainers' instance; every copy serves its own
at `/privacy`; also Hub > Privacy policy and `/doctor/privacy`). The shipped text describes the maintainers' instance: an operator
of another copy is the controller of that copy and must review the policy text for it, and set the three values below. Its text is in `code/web/src/legal/privacy.en.ts` and `privacy.pt-BR.ts`, the facts behind it in
`docs/design/33-privacy-audit.md`, and what the owner must still decide in `docs/PRIVACY-OWNER-CHECKLIST.md`. Three
public build values name who is responsible; they are contact details the owner chooses to publish, never secrets:

| Variable | Shown as | Default when empty |
|----------|----------|--------------------|
| `VITE_PRIVACY_CONTROLLER_NAME` | the controller ("Responsible for that data") | "the Lotties project maintainers" |
| `VITE_PRIVACY_CONTACT_EMAIL` | the contact, as a `mailto:` link (a plain address only; anything else is ignored) | the repository's issue tracker for questions and a private GitHub report for anything personal |
| `VITE_PRIVACY_DPO` | the encarregado (data protection contact) | "the contact above" |

A value that is empty, a `<placeholder>`, longer than 200 characters or has control characters falls back to the
default, so the page never shows a marker. They reach the bundle like `VITE_REPO_URL`: `docker-compose.yml` build
args, the web `Dockerfile`, `deploy/homelab/deploy.sh` (from `deploy/homelab/.env`; a changed value rebuilds the web
image) and, for the iOS/Android build, `code/web/.env.native.local`. Change them with a new web build. Keeping the
policy honest: every change that adds a data flow or a third party updates the policy content and the audit
(`CLAUDE.md`).

### Footer links

The public footer (landing page and the pages that reuse it) and Hub > About show a few outbound links, each from a
public web build value and hidden when it is unset:

| Link | Value | Default |
|------|-------|---------|
| Source code on GitHub | `VITE_REPO_URL` | hidden |
| Report a problem | `VITE_ISSUES_URL` | `VITE_REPO_URL` + `/issues/new`; else `mailto:` `VITE_PRIVACY_CONTACT_EMAIL` (subject and the app version only); else hidden. A github.com new-issue page opens the prefilled bug form (below) |
| Support the developer | `VITE_SUPPORT_URL` | hidden |
| Voice assistant commands | none (the public page `/voice-commands`) | always shown |

Only http/https addresses are accepted (anything else hides the link). The addresses carry no user or baby data. When
the "Report a problem" address is a GitHub new-issue page (`https://github.com/<owner>/<repo>/issues/new`, from
`VITE_ISSUES_URL` or derived from `VITE_REPO_URL`), the link opens the bug form `.github/ISSUE_TEMPLATE/bug.yml` with
four fields prefilled from the query string: `template=bug.yml&version=<app version>&platform=<Web browser|iOS app|Android app>&language=<en|pt-BR>&screen=<route path>`.
The route path has no query or hash and every segment that is not a plain route word (an id, a number, a token)
becomes `:id`; nothing else is added (no account, baby, name, token or event). Any other address is used as is. The
four values travel only in the link the person opens; the person reviews the form and submits it on github.com, and
Lotties itself makes no request to GitHub. The form only works
once the repository is public; to try it before, copy `.github/ISSUE_TEMPLATE/` to a throwaway public repository and
open `https://github.com/<you>/<throwaway>/issues/new?template=bug.yml&version=v0.0.0&platform=iOS%20app&language=en&screen=%2Fhub`. While the repository is private, leave `VITE_REPO_URL` empty; at the public
flip set it (and, if wanted, `VITE_SUPPORT_URL`) in `deploy/homelab/.env` and redeploy: the changed values rebuild the
web image. They reach the bundle like the privacy values above (compose build args, the web `Dockerfile`,
`deploy/homelab/deploy.sh`, `code/web/.env.native.local` for the native build).

### Phone app links

The landing page has a "Get the phone app" section (after "See it in action") that sends visitors to the beta tests of
the iPhone and Android apps (docs/MOBILE-RELEASE.md). It is plain outbound links in a new tab (no script, nothing about
the person), and each part appears only when its link is set (http/https only, anything else counts as unset); with all
four empty the whole section is absent, and the store apps never show it. Values are public build values like
`VITE_REPO_URL`, set in `deploy/homelab/.env` (or the root `.env` for compose) and redeployed; a changed value
rebuilds the web image.

| Value | What it is | Shown as |
|-------|------------|----------|
| `VITE_TESTFLIGHT_URL` | TestFlight public link: App Store Connect > the app > TestFlight > External Testing > the group > Public Link (`https://testflight.apple.com/join/<code>`) | iPhone card with "Join on TestFlight" |
| `VITE_ANDROID_TESTERS_GROUP_URL` | The Google Group whose members are the Play closed-test testers (`https://groups.google.com/g/<group>`) | Android step 1, "Join the testers group" |
| `VITE_ANDROID_OPTIN_URL` | Play Console > the app > Testing > Closed testing > the track > Testers > "How testers join" link (`https://play.google.com/apps/testing/app.lotties.app`) | Android step 2, "Opt in with the same account" |
| `VITE_PLAY_STORE_URL` | The Play listing (`https://play.google.com/store/apps/details?id=app.lotties.app`) | "Install from Google Play" button |

The Android card is drawn when at least one of its three values is set. "Found a bug? Open an issue on GitHub" under the
cards is the footer's "Report a problem" link (`VITE_ISSUES_URL`, else `VITE_REPO_URL` + `/issues/new`), hidden
when neither exists.

Operational facts the policy relies on (check them when the setup changes): the API logs no IP addresses, request
lines or record content; the web container's nginx keeps its stock access log (client address from
`X-Forwarded-For`, path, user agent); a reverse proxy's access log may record the query string of
`/api/v1/address/*` (the address search text), so exclude that path there if you do not want it kept; HSTS is not
set yet (see "Reverse proxy and TLS").

## Token storage trade-off

The OIDC library keeps the user, access token and refresh token in `localStorage`, which is required for offline use and silent renew in a pure SPA. Any script that runs on the page can read them, so the main mitigation is the CSP: no inline or eval scripts and no third-party script origins (`style-src 'unsafe-inline'` is allowed only because MUI/emotion injects styles). Further mitigations: refresh token rotation, short access token lifetimes, and a minimal dependency set (`npm audit` runs in CI). If your threat model needs more, put a backend-for-frontend with HttpOnly cookies in front instead.

## Database roles

Apply the EF Core migrations with a separate, more privileged role and run the API with a limited role. By default the API does not run migrations itself; see [Applying migrations](#applying-migrations) for the supported ways. Migration tooling reads `DB_MIGRATOR_USER` / `DB_MIGRATOR_PASSWORD` (falling back to the app credentials).

```sql
-- Run as a database administrator. Replace the placeholders; use generated passwords.
CREATE ROLE lotties_migrator LOGIN PASSWORD '<generated-migrator-password>';
CREATE ROLE lotties_app      LOGIN PASSWORD '<generated-app-password>';

CREATE DATABASE lotties OWNER lotties_migrator;
REVOKE ALL ON DATABASE lotties FROM PUBLIC;
GRANT CONNECT ON DATABASE lotties TO lotties_app;

\c lotties
-- The migrator owns the schema objects it creates.
ALTER SCHEMA public OWNER TO lotties_migrator;
GRANT USAGE ON SCHEMA public TO lotties_app;

-- Apply the schema as the migrator (see "Applying migrations": dotnet ef, DB_AUTO_MIGRATE, or a generated script).

-- Run once after the migration, and again after each migration that adds tables:
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO lotties_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO lotties_app;

-- Or make it automatic for objects the migrator creates later:
ALTER DEFAULT PRIVILEGES FOR ROLE lotties_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lotties_app;
ALTER DEFAULT PRIVILEGES FOR ROLE lotties_migrator IN SCHEMA public
  GRANT USAGE ON SEQUENCES TO lotties_app;
```

Put `lotties_app` in `DB_APP_USER` / `DB_APP_PASSWORD`. Never give the migrator credentials to the running API container, unless you deliberately opt in to `DB_AUTO_MIGRATE` (below). The same grants are in `docs/sql/grant-app-role.sql` (role names passed as psql variables: `psql -v app_role=lotties_app -v migrator_role=lotties_migrator -f docs/sql/grant-app-role.sql`).

### Applying migrations

The migrations are the EF Core code-first migrations in `code/api/src/Lotties.Infrastructure/Persistence/Migrations/`. There is no checked-in SQL script. Supported ways, in order of preference for production:

**Dedicated migrator role.** A separate non-superuser role can run the migrations (`dotnet ef database update` or `DB_AUTO_MIGRATE=true`) if it owns the tables and may create objects in the schema. `docs/sql/grant-migrator-role.sql` sets that up once, as an admin (`psql -v migrator_role=<migrator> -v app_role=<app role> -f docs/sql/grant-migrator-role.sql`), and is idempotent: it makes the role the owner of the existing tables, gives it `CREATE` on the schema, and sets the API role's default privileges for tables the migrator creates. Never make the migrator a member of a superuser role.

1. **`dotnet ef` (recommended, the default).** Run as the migrator role, from `code/api`, using the local tool manifest (`dotnet-tools.json`, `dotnet-ef` 10.0.13, which needs the .NET 10 SDK or runtime):

   ```bash
   cd code/api
   dotnet tool restore
   DB_HOST=... DB_PORT=5432 DB_NAME=lotties DB_MIGRATOR_USER=lotties_migrator DB_MIGRATOR_PASSWORD=... \
     dotnet ef database update --project src/Lotties.Infrastructure --context LottiesDbContext
   ```

   The design-time factory reads `DB_HOST`, `DB_PORT`, `DB_NAME` and `DB_MIGRATOR_USER` / `DB_MIGRATOR_PASSWORD` (falling back to `DB_APP_*`).
   `--context LottiesDbContext` is required: the project has a second context, `LottiesDataDbContext` (the data plane of
   docs/design/47-bring-your-own-database.md), and without the option `dotnet ef` stops with "More than one DbContext was
   found" before it touches the database. `LottiesDbContext` owns every table of the Lotties database, the data tables
   included. `LottiesDataDbContext` has its own chain for user stores only (see "Applying migrations to user stores"
   below): never run `dotnet ef database update --context LottiesDataDbContext` against the Lotties database (its
   design-time connection points at a `.invalid` host on purpose, and the chain's first step refuses a database that
   holds the Lotties control tables).

2. **SQL for a DBA.** Generate the idempotent script on demand and review/apply it with `psql` as the migrator (do not commit the output):

   ```bash
   cd code/api
   dotnet tool restore
   dotnet ef migrations script --idempotent --project src/Lotties.Infrastructure --context LottiesDbContext -o out.sql
   psql -U lotties_migrator -d lotties -f out.sql
   ```

3. **`DB_AUTO_MIGRATE=true` (opt-in, for development and self-hosting convenience).** The API applies pending migrations at startup, after the host is built and before it serves requests or starts the push scheduler. It is off by default; accepted values are `true`/`false` (any case) and `1`/`0`, anything else fails startup.
   - It connects with a separate connection built from `DB_MIGRATOR_USER` / `DB_MIGRATOR_PASSWORD` (falling back to `DB_APP_*`, like `dotnet ef`); request handling keeps using the limited app role. The migrator role needs DDL rights (owner of the schema, as in "Database roles"), and the app role gets its privileges from `ALTER DEFAULT PRIVILEGES` (see `docs/sql/grant-app-role.sql`). This means the API container holds the migrator credentials, which is why it is not the production default.
   - Several instances starting together are serialized by a PostgreSQL session advisory lock (`pg_try_advisory_lock`, fixed key) on the migrator connection: one migrates, the others wait (polling every second, up to 5 minutes) and then find nothing pending. Waiting longer fails startup.
   - The log lists the pending migration names, the result and the duration; connection strings and passwords are never logged. Any failure (connection, lock timeout, migration error) is logged as critical and stops startup, so the API never serves a half-migrated schema.
   - It is skipped when the runtime database is not PostgreSQL (the SQLite integration-test host creates its schema itself).

Do not use `EnsureCreated()` against a real database: it creates the tables without the `__EFMigrationsHistory` table, after which migrations can no longer be applied.

#### Bring your own database: turning it on

"Bring your own database" (docs/design/47-bring-your-own-database.md; what families read: docs/BYO-DATABASE.md) lets a
baby's Owner keep that baby's care records in a Postgres database of her own. It is **off by default**; with it off the data
store routes answer 404, no key is needed and nothing below runs. The sections after this one (migrations to user stores,
moves, account deletion, connections) describe how it behaves once on.

**1. Migrations first (needed even with the flag off).** The API reads each baby's store pointer on every request, so these
control migrations must be applied before (or with) the API release that carries them, the usual way ("Applying migrations"
above). All are additive and stay empty until someone uses the feature; none rewrites existing rows:

| Migration (control chain, `LottiesDbContext`) | Adds |
| --- | --- |
| `20261107124403_DataStores` | table `data_stores`; columns `babies.data_store_id` (null = Lotties' database) and `babies.store_epoch` |
| `20261107234401_DataStoreSchemaVersion` | `data_stores.schema_version` |
| `20261108010930_DataStoreManagement` | `data_stores.provider_label`, `last_checked_at`, `last_check_result` |
| `20261108025621_DataStoreMoves` | table `data_store_moves` |
| `20261108135326_AccountDeletionBlock` | `babies.account_deletion_started_at` |

The data chain (`LottiesDataDbContext`, baseline `20261107234416_DataBaseline`) is never applied to the Lotties database:
the API applies it to each family's database itself (next section). After applying, re-run the app role grants if your
default privileges do not cover new tables (`docs/sql/grant-app-role.sql`).

**2. The keys (a Secret).** Connection details are sealed with AES-256-GCM under a data key wrapped by a key-encryption key
(KEK) from configuration, never from the database. Each KEK is base64 of 32 random bytes with an id of 1 to 32 lower-case
letters, digits or dashes:

```bash
openssl rand -base64 32    # one KEK; keep it in your secret store, never in the repository or a log
```

| Setting (env) | Meaning |
| --- | --- |
| `Stores__Enabled` | `true` turns the feature on (default `false`) |
| `Stores__Allowlist__0`, `__1`, ... | Accounts that may use it: a `users.id` guid or an OIDC `sub` (not an e-mail; at most 100). Empty = nobody |
| `Stores__KeyEncryptionKeys__<id>` | A KEK, for example `Stores__KeyEncryptionKeys__k1=<base64>`. Secret |
| `Stores__CurrentKeyId` | The KEK id every new seal uses; must be one of the configured ids |
| `StoreEndpointGuard__DeniedNetworks__0` | Extra refused network, at least the lab's public address (`<ip>/32`) |

With the flag on, startup fails on a missing current key, an unknown current key id, a malformed id or a key that is not
32 bytes (the messages name ids only). Put the KEKs in the API's Secret, never in a ConfigMap or `values` file. Back up
the KEKs with the database backups' secrets: without the KEK that sealed a row, that family's baby is unreachable
(`store_unavailable`; the seal failure kind is logged) until the Owner enters her details again (Settings > Where your data
lives: **Update connection details** while the records are in her database, **Replace the connection details** while they
are with Lotties). While the records are in her database, new details are saved only when both endpoints reach the
database whose `lotties.store_meta` names the store (a read-only check before saving); anything else answers `409
store_not_same_database` and changes nothing.

**Home lab (`deploy/homelab/deploy.sh`).** Set these in `deploy/homelab/.env` (placeholders in `.env.example`); the script
puts every `Stores__*` value only in the Secret `lotties-secrets` and gives the API pod each one as a `secretKeyRef` of the
same name (only the names are on the helm command line; the values are never printed):

```bash
Stores__Enabled=true
Stores__Allowlist=<owner users.id or sub>[,<another>]   # comma-separated; stored as Stores__Allowlist__0, __1, ...
Stores__CurrentKeyId=k1
Stores__KeyEncryptionKeys__k1=<openssl rand -base64 32>
```

- With `Stores__Enabled=true` the run stops before it changes anything when `Stores__CurrentKeyId` is missing or not a
  valid id, when the key it names is missing, or when any key is not base64 of exactly 32 bytes.
- Like the other Secret keys, a setting left out of `.env` keeps what the Secret has, and one set to empty removes it
  (`Stores__Allowlist=` clears the list). Keys already in the Secret are kept even when `.env` does not list them, so a
  rotation only adds the new key and changes `Stores__CurrentKeyId`; remove an old key (set it to empty) only when the query
  below no longer lists it. If the script cannot read the Secret (other than "not found"), it stops: applying without the
  old keys would drop them.
- In `.env` a key id must be letters and digits only (it is part of a shell variable name); the API also accepts dashes.
- `Stores__Enabled=false` (or left out on a new Secret) keeps the feature off; the keys stay in the Secret.
- The tuning settings (`Stores__Moves__*`, `Stores__DataSources__*`) are not secrets: uncomment them in
  `deploy/homelab/values/api.yaml`. `StoreEndpointGuard__DeniedNetworks__0` (the lab's public address) is not carried by
  the script: it names the lab's address, so it does not belong in the repository's values file; add it before
  allowlisting anyone but the owner (step 4).

**3. Rotating a key.** Add the new KEK beside the old one, point `Stores__CurrentKeyId` at it and restart. New saves are
sealed under the new key; existing rows keep opening with the old one. **No job re-wraps existing rows yet**
(`IStoreCredentials.Rewrap` exists but nothing calls it), and a row is re-sealed only when its Owner saves new connection
details, so keep every old KEK configured while any row still uses it. Rows per key id (the id is in the sealed header:
magic, version, id length, id):

```sql
SELECT convert_from(substring(sealed_descriptor FROM 6 FOR get_byte(sealed_descriptor, 4)), 'UTF8') AS key_id, count(*)
FROM data_stores WHERE sealed_descriptor IS NOT NULL GROUP BY 1;
```

Only remove a KEK when that query no longer lists it. A **leaked KEK** cannot be fixed by rotation alone (the stored blobs
still open with it): rotate, then ask the affected Owners to change their roles' passwords at their provider and save the
new details (which re-seals them under the new key).

**4. Allowlist and egress.** Allowlist the owner first. Before allowlisting anyone else, check and apply the egress
`NetworkPolicy` template by hand (`deploy/homelab/optional/api-egress-networkpolicy.yaml`, not applied by `deploy.sh`; steps in
its header; see "Connections to user stores" below) and set `StoreEndpointGuard__DeniedNetworks__0`.

**5. Kill switches.**

- One store: set its `data_stores.state` to `Disabled` (see "Connections to user stores"). Nothing is deleted; only the
  operator changes it back.
- Everything: `Stores__Enabled=false` and restart. The data store routes answer 404, the move worker stops, and every baby
  whose records are in a family's database answers `503 store_unavailable` on every way in (the app keeps their changes in
  its outbox); nothing falls back to the Lotties database. Hosted babies are not affected. A move that was running stays in its row and is
  picked up by the worker's sweep once the flag is on again (lease and attempt rules in "Moving a baby between databases").
- One account: remove it from `Stores__Allowlist`. Its routes answer 404, so it can no longer save, test or move, but a baby
  already on its own database keeps being served there (the allowlist guards the data store routes, not the routing).

**6. Consent and policy.** Setting up a store requires the optional consent `byo_database` (the app asks for it). The privacy
policy does not have the "Your own database" section yet: the shipped policy is version 14 and that section is held in
docs/legal-held/byo-database/ until the next material policy version (docs/design/33-privacy-audit.md section 17).

#### Applying migrations to user stores

A family that brings its own database (docs/design/47-bring-your-own-database.md; off unless `Stores:Enabled=true`, and only
for accounts on `Stores:Allowlist`) gets the data tables in schema `lotties` of that database, from a **separate migration chain**:
`code/api/src/Lotties.Infrastructure/Persistence/DataMigrations/` (context `LottiesDataDbContext` in its external-store
shape, history table `lotties.__ef_data_migrations`). Its baseline `DataBaseline` creates the first 12 data tables and
`lotties.store_meta` (the store's own row: store id, epoch, schema version, state) without any foreign key to a control
table, and seeds the built-in event types as they are today; `AddPredictionOutcomes` (2026-11-25) adds the 13th,
`prediction_outcomes`. The Lotties database is never migrated with this chain: it
keeps its own (above), the data chain's design-time connection never resolves, and the baseline's first statement stops on
a database that holds the Lotties control tables.

There is nothing to run by hand. The API migrates a store **lazily**, the first time a request needs it after a release
(never at startup, so a store that is down cannot block a deploy):

- It connects with the store's **migrator** role on the store's migrator endpoint (the direct one: a transaction pooler
  breaks the session advisory lock), pinned and TLS-checked like every store connection, unpooled.
- It refuses an **app role** that can do more than read and write the data tables (superuser-like, owns objects in `lotties`,
  may create in `public` or `lotties`): state `RoleTooPowerful`, error `store_role_too_powerful`.
- It refuses a database that holds the Lotties control tables or a `lotties` schema set up for another store: state
  `SchemaConflict`, error `store_schema_conflict`.
- It takes a session advisory lock in that database; another API instance migrating the same store makes a request wait
  (exponential backoff with jitter, up to `Stores:Migrator:LockWaitSeconds`, default 5) and then answer `store_migrating`.
- It refuses a store that holds a data migration this API does not know (a release was rolled back): state `SchemaAhead`,
  error `store_schema_ahead`; deploy the newer API again. Data migrations stay additive, like the control chain's.
- It applies the pending data migrations, each in its own transaction (a killed connection rolls the step back; the next
  run applies it again), then records `Ready` in `lotties.store_meta` and in `data_stores.state` / `schema_version`. A
  failure records `MigrationFailed` (`store_migration_failed`); a store that cannot be reached records `Unreachable`
  (`store_unavailable`).
- A store found ready is trusted for `Stores:Migrator:ReadyRecheckSeconds` (default 300); after a failure the instance leaves
  the store alone for `Stores:Migrator:FailureRetryInitialSeconds` (default 5), doubling up to `FailureRetryMaxSeconds`
  (default 300), and answers the same error meanwhile. Every `store_*` error is a 503 the clients retry.
- Logs carry the store id, the state and the error's type, never a host, a user name or the database's own error text.

A data migration that seeds a new built-in event type must be added to **both** chains: the control chain for the Lotties
database and the data chain for user stores (`dotnet ef migrations add <Name> --project src/Lotties.Infrastructure --context
LottiesDataDbContext --output-dir Persistence/DataMigrations --namespace Lotties.Infrastructure.Persistence.DataMigrations`;
no `DB_*` values are read). `DataMigrationChainTests` fails until the data chain matches the data model, so a change to a
data table cannot reach one chain only. A store that is behind on seeds rejects events of the newer type until the API
migrates it.

#### Moving a baby between databases

The Owner's `POST /babies/{id}/data-store/move-in` and `/move-out` (docs/design/47-bring-your-own-database.md section 6, task T7)
move a baby's records between the Lotties database and her own; the control migration `DataStoreMoves` adds the table
`data_store_moves` (one row per baby: its latest move; additive, empty until someone moves). While `Stores:Enabled` is on, each API
instance runs a **move worker** in the background; with the flag off nothing runs, nothing sweeps and nothing is read.

- A move blocks the baby's writes (`503 store_moving`, clients retry) while it copies and verifies, usually seconds to a minute;
  reads go on. The baby's store pointer and epoch switch only after the copy matched the source, in one transaction.
- The **old copy** stays in the source for the undo window and is then deleted by the worker's sweep. Until then the Lotties database
  still holds a moved-in baby's records (the privacy gain starts after the window). `GET .../data-store` returns the date
  (`move.oldCopyKeptUntil`); the web app does not show it yet.
- A move whose instance stopped (restart, crash, deploy) is picked up by any instance's sweep once its lease runs out and starts
  again from the beginning; after `MaxAttempts` runs it fails and the baby stays where it was. A failed move deletes what reached
  the target, or leaves it to the sweep when the target is down.
- Logs carry the direction, counts, durations, failure codes and exception types only: no baby, store or record id, no content.

| Setting (env) | Default | Meaning |
| --- | --- | --- |
| `Stores__Moves__UndoWindowDays` | 7 | Days the old copy is kept (0 to 90; 0 deletes it at the next sweep) |
| `Stores__Moves__BatchSize` | 500 | Rows per transaction of the copy (50 to 5000) |
| `Stores__Moves__DrainSeconds` | 5 | Wait after a move starts, for requests already running (0 to 120) |
| `Stores__Moves__LeaseSeconds` | 120 | How long a stopped instance's move waits before another resumes it (30 to 3600; more than twice the drain) |
| `Stores__Moves__SweepSeconds` | 60 | Interval of the sweep for stopped moves, old copies and leftovers (5 to 3600) |
| `Stores__Moves__MaxAttempts` | 3 | Runs of one move before it is given up (1 to 10) |
| `Stores__Moves__CleanupRetryMinutes` | 60 | Wait before a failed delete of an old copy or leftovers is tried again (1 to 1440) |

Values out of range fail startup (only while `Stores:Enabled` is on).

#### Account deletion and a family's own database

Deleting an account (`DELETE /me`, design 47 section 9, task T10) always erases the Lotties side, her store descriptors included,
and drops their pools and breakers in the instance that served the request (another instance closes its pool once it sees the row
gone, or after the idle time). Her own database is touched only when she ticks "also delete these babies' records in my own
database" (`?wipeOwnDatabase=true`, off by default): the API then deletes those babies' rows in the 13 data tables there (the store
a baby points at, an old copy in its undo window, a failed move's leftovers), through the app role, and drops no schema or role.
Each store gets at most 30 s; a store that is down, slow or behind an open breaker does not hold the deletion up: Lotties' side is
erased and the app tells her which babies' records are still in her database. A deletion is refused with `409 store_move_in_progress`
while a move of one of her babies runs (minutes), and with `409 account_deletion_in_progress` while another deletion of the same
account runs. For the time of the deletion her babies' writes answer `503 store_account_deleting` (clients retry; the babies are gone
moments later) and no move of them can start; the wipe first waits `Stores:Moves:DrainSeconds` so requests already running finish.
The block is the column `babies.account_deletion_started_at` (control migration `20261108135326_AccountDeletionBlock`, additive and
empty until someone deletes an account); a failed deletion clears it, and one that nobody cleared (the instance stopped) expires after
10 minutes. Logs carry counts and exception types only. No setting.

#### Connections to user stores

With `Stores:Enabled=true` (still off by default, and only accounts on `Stores:Allowlist` can save a store) a baby whose records
live in a family's database is served from that database: requests no longer answer `store_unavailable` just because the store is
external. Nothing changes for hosted babies, and with the flag off nothing of this is registered.

- Runtime queries use the store's **app** role only, through one pooled connection source per store and API instance (at most 5
  connections each, 5 s connect and 15 s command timeouts, `Application Name=lotties`); the migrator role is used only by the
  migrator above. Each pool is built from the store's `data_stores` row: the sealed descriptor is opened (it needs the same
  `Stores__KeyEncryptionKeys__*` / `Stores__CurrentKeyId` as the API that sealed it), the app host is resolved and checked by the
  egress guard again (`StoreEndpointGuard__*` applies) and the connection goes to the pinned address with TLS verified against the
  typed host name.
- A pool is closed after `Stores:DataSources:IdleMinutes` (env `Stores__DataSources__IdleMinutes`, 1 to 1440, default 10) without
  use, when the owner saves new credentials or removes the store, when the store stops being `Ready` and, past
  `Stores:DataSources:MaxCount` (1 to 1000, default 50) live pools per instance, the least recently used one. Work in flight
  finishes first. A new pool resolves and checks the host again. Budget the families' connection limits with this: up to 5
  connections per store **per API replica**.
- To stop using a store at once without deleting anything, set its `data_stores.state` to `Disabled` (the kill switch): the next
  request answers `store_unavailable` and the instance closes the pool. Only the operator changes it back.
- Logs carry the store id, the coarse failure class and, for a refused host or an unreadable descriptor, an `endpoint_*` code or the
  seal failure kind; never a host, address, database, user, password or connection string.
- **Egress policy (manual, optional):** the application guard is the only control that runs today. The Kubernetes egress policy
  that would back it up (`deploy/homelab/optional/api-egress-networkpolicy.yaml`, design 47 section 3.2 step 7) is a template that
  `deploy.sh` does not apply; check and apply it by hand (the steps are in its header) before allowlisting anyone but the owner, and
  set `StoreEndpointGuard__DeniedNetworks__0=<lab public IP>/32` either way.

#### Migrations that seed built-in event types

Built-in event types are rows in `event_types` (with `baby_id` null) inserted by migrations, and clients only learn about them from `GET /babies/{id}/event-types`. Until the migration is applied the API does not serve the type, so phones show neither its tile nor its form, and the API rejects events that reference the new type id.

- `NasalSuction` (`20261022000952_NasalSuction`): adds the built-in `nasal_suction` type (Nasal suction / Aspiração nasal, instant, optional `tool` and `saline`). Seed only: one insert, no table changes, no event rewrites, no new grants. Apply it with `dotnet ef database update` (option 1 above) or let `DB_AUTO_MIGRATE=true` apply it at startup, **before** deploying the web build that offers the Nasal suction preset; the preset stays hidden until the type is served.
- `BellyMassage` (`20261022011434_BellyMassage`, after `PrescriptionDayParts`): adds the built-in `belly_massage` type (Belly massage / Massagem na barriguinha, timed, optional `reason` and `helped`, plus the hidden pause keys). Seed only: one insert, no table changes, no event rewrites, no new grants. Apply it with `dotnet ef database update` (option 1 above) or let `DB_AUTO_MIGRATE=true` apply it at startup, **before** deploying the web build that offers the Belly massage preset; the preset stays hidden until the type is served.
- `FussyEvent` (`20261022020422_FussyEvent`, after `BellyPainPattern`): adds the built-in `fussy` type (Fussy / crying / Choro / irritação, timed, optional `intensity` and `what_helped`, plus the hidden pause keys). Seed only: one insert, no table changes, no event rewrites, no new grants. Apply it **before** deploying the web build that offers the Fussy preset; the preset stays hidden until the type is served.
- `MoreEventTypes` (`20261022213633_MoreEventTypes`, after `DoctorProposals`): adds eight built-in types (`nail_trim`, `temperature`, `spit_up`, `teething`, `milestone`, `symptom`, `outdoor`, `skin_care`). Seed only: one insert of eight rows, no table changes, no event rewrites, no new grants. The temperature field uses the new optional `decimals` member of the field JSON; an older API build would read that field without its one-decimal limit, so deploy the API build of this change with the migration. It is applied at the next deploy like the others (`dotnet ef database update` or `DB_AUTO_MIGRATE=true`), **before** the web build that offers the eight presets; each preset stays hidden until its type is served.

#### Migrations of the notification preferences

- `BellyPainPattern` (`20261022014026_BellyPainPattern`) and `FussyAndOvertiredPrefs` (`20261022021117_FussyAndOvertiredPrefs`, right after `FussyEvent`): add `baby_notification_preferences.belly_pain_pattern`, then `overtired_warning` and `fussy_pattern` (all `boolean NOT NULL DEFAULT FALSE`, so stored rows stay valid with the new kinds off) and recreate the scheduler's filtered candidate index `ix_baby_notification_preferences_baby_id` with the wider filter (dropped and created again inside the migration; no data is dropped or rewritten, no new grants). Apply them with the API that sends the new kinds; until then the API keeps working on the old columns. From this API version `PUT /babies/{id}/notification-preferences` merges (an omitted field keeps its stored value), so an older web build still in a browser cache can no longer turn off a kind it does not know.
- `DiaperHeadsUpPrefs` (`20261022045238_DiaperHeadsUpPrefs`, right after `FussyAndOvertiredPrefs`): adds `baby_notification_preferences.diaper_wet_headsup` and `diaper_dirty_headsup` (`boolean NOT NULL DEFAULT FALSE`, the heads-ups stay off for stored rows) and recreates `ix_baby_notification_preferences_baby_id` with the filter widened to them (dropped and created again inside the migration; no data dropped or rewritten, no new grants). Apply it with `dotnet ef database update` (or `DB_AUTO_MIGRATE=true`) together with the API that plans `diaper_wet_headsup` / `diaper_dirty_headsup`; the predictions' `diaper` part needs no migration. An older web build keeps working: it does not send the new fields, and the merge keeps them.

## Medicine catalog (ANVISA official list)

The shared catalog can be filled with Brazil's registered medicines (brand names, forms and active ingredients) from ANVISA's open data, plus a small curated list (`code/api/tools/Lotties.CatalogImporter/Data/curated-products.json`, not reviewed by a pharmacist), by the admin tool `code/api/tools/Lotties.CatalogImporter` (design, licence, mapping and safety rules: [docs/design/13-anvisa-catalog.md](design/13-anvisa-catalog.md)). It is optional: the app works without it.

1. Apply the migration `ProductExternalRef` (`20261022143647_ProductExternalRef`, right after `DiaperHeadsUpPrefs`) with the API version that ships it, like any other migration (see [Applying migrations](#applying-migrations)). It only adds nullable columns to `products` (`source`, `external_ref`, `presentation`, `ambiguous_name`, `inactive_since`) and the partial unique index `ix_products_source_external_ref`; no data is rewritten and no grant is needed.
2. Run the importer from a machine that can reach the database (an admin workstation through a VPN or port-forward, or a one-off job). Never from inside the API pod: the pod has no SDK and must not download files. It needs the .NET 10 SDK and outbound HTTPS to `dados.anvisa.gov.br` (or the two CSV files copied to that machine).
3. Dry run first (no database connection): `dotnet run --project code/api/tools/Lotties.CatalogImporter -- --dry-run --lookup "Luftal,Simeticona"`. Check the counts and the spot checks.
4. Real run, with the same variables as the API: `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_APP_USER`, `DB_APP_PASSWORD` (the app role has `SELECT, INSERT, UPDATE, DELETE` on all tables, which is enough), or `--use-migrator` to connect with `DB_MIGRATOR_USER`/`DB_MIGRATOR_PASSWORD` instead: `dotnet run --project code/api/tools/Lotties.CatalogImporter`. Set the variables in the shell (for example from a password manager), never on the command line or in a committed file; the tool prints the host and database name, never the user or password. One transaction; about 20 s for the full list (8,880 official + 7 curated products) on a local database; re-running changes only what changed in the sources. The curated list ships next to the tool (`--curated <path|none>` to change or skip it).
5. Strengths (migration `ProductStrength`, `20261023162441_ProductStrength`, right after `AccountDeletion`): apply it with the API version that ships it (two nullable columns on `products`, `strength_key` and `strength_text`; no backfill; old pods ignore them). Until the importer runs again every strength is NULL and the "same active ingredient" list shows each alternative as "strength not known" (neutral, search unchanged). Rollout order: (a) deploy the API; (b) the owner, from the admin machine, runs the dry run and then the real run, both reading the cached files (use `--refresh` only if the cache is old): `dotnet run --project code/api/tools/Lotties.CatalogImporter -- --dry-run`, check the lines "CMED presentations whose strength reads as one unambiguous amount" and "products with a structured strength key", then `dotnet run --project code/api/tools/Lotties.CatalogImporter` with the `DB_*` variables set in the shell. The second run updates the products whose strength changed and the six curated ones; nothing else changes. The agent never runs these.
6. Refresh monthly (ANVISA updates the registrations monthly, the CMED price list about monthly) with the same command plus `--refresh` to download again. Products that left the list are marked inactive (hidden from search, still readable for linked medications), never deleted. The downloads live in `--cache-dir` (default `<temp>/lotties-anvisa-cache`), never in the repository.

## Podman

The stack is verified with Podman (6.x) and `podman-compose`; Docker is not required.

- Use `podman-compose up --build` (or `podman compose`) in place of `docker compose`. Image and `build:` syntax are the same.
- Podman builds OCI images by default, which drop the Dockerfile `HEALTHCHECK`; the API healthcheck is therefore also declared in `docker-compose.yml`. With plain `podman build`, add `--format docker` if you want the Dockerfile one.
- Short image names (`postgres:16`, `nginx`) resolve through your registries.conf; if prompted, choose docker.io or use fully qualified names.
- Rootful Podman inside WSL can fail creating bridge networks with `nftables error` (missing `nft` tables). Workarounds: install/enable nftables in the distro, run Podman rootless, or use `--network host` with a different host port for ad-hoc tests (port 80 may already be taken by another reverse proxy).
- The unprivileged web image was run like the Kubernetes pod (`--read-only --user 101`, tmpfs `/tmp` and `/etc/nginx/conf.d` with `mode=0777,notmpcopyup`, `--cap-drop ALL`, `--network host`): it starts with the default `API_UPSTREAM=api:8080` and no such host (502 on `/api/`, the rest served), proxies `/api/` to `API_UPSTREAM`, and keeps the CSP, `no-cache` on `/`, `sw.js`, `manifest.webmanifest` and the SPA fallback, `immutable` on `/assets/*`. Podman's default `--tmpfs` is not writable for uid 101 (root-owned, copied up), unlike an `emptyDir`.
- What was checked by running the built images: nginx starts with the CSP rendered from `VITE_OIDC_AUTHORITY`, `/api/` is proxied to the API (unauthenticated `GET /api/v1/me` returns 401), `/assets/*` is immutable, `sw.js` and `index.html` are `no-cache`, SPA fallback works (`/invite` returns the app), the API runs as the non-root `app` user and its `/health` probe succeeds. Not checked: `podman-compose up` end to end with a real database and identity provider.

## Keycloak outgoing email (Brevo or any SMTP relay)

`deploy/keycloak/configure-realm-smtp.sh` sets the realm's Email settings through the admin API (idempotent, `--dry-run` first). Credentials come from the environment only: `SMTP_HOST` (Brevo: `smtp-relay.brevo.com`), `SMTP_PORT` (587, STARTTLS), `SMTP_USER` (the SMTP login from Brevo's SMTP & API page), `SMTP_PASSWORD` (an SMTP key), `SMTP_FROM` (a sender on a domain verified with SPF and DKIM at the provider), plus the `KC_*` admin variables from `configure-realm.sh`. Set `REALM_VERIFY_EMAIL=1` to also require email verification for new users. Never put these values in the repo.
