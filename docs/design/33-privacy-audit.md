# 33. Privacy data flow audit (2026-10-23)

What personal data Lotties handles, where it goes, why, for how long, who sees it, and how it is exported and deleted.
Written from the code (`code/api`, `code/web`, `code/mobile`, `code/keycloak-theme`), the deploy kit (`deploy/homelab`,
`docker-compose.yml`, `code/web/nginx.conf`) and the design docs, as the factual base of the public privacy policy
(`https://lotties.app/privacy`, content in `code/web/src/legal/`). **Not legal advice.** The proposed legal bases are a
starting point for the owner and a Brazilian lawyer or privacy specialist. Every item marked `OWNER TO CONFIRM` is
something the repository cannot prove; the consolidated list is in `docs/PRIVACY-OWNER-CHECKLIST.md`.

Method: every claim below was checked against the code named in its row. "Built" means in the code on `main` at
`62f387b`; "deployed" means the home lab kit passes it to production as committed (the cluster may have values set
outside the repository: `OWNER TO CONFIRM`).

## 1. Where the data lives

| Place | What | Facts |
| --- | --- | --- |
| Web app container (`lotties-web`, nginx) | the SPA files | no personal data stored; its stock access log (the image's default `main` format, `nginx.conf` sets no `access_log`) writes the client address from `X-Forwarded-For`, time, request line, status, size and user agent of each static/page request to stdout; the cluster's log shipper copies every pod log, this one included, to Loki, which keeps it 7 days (row 18) |
| API container (`lotties-api`, .NET 10) | no local storage | logs to stdout (below); keeps rate-limit counters and the address-lookup answer cache in memory only; Napper and backup uploads are read in memory, never written to disk (no `File.*` or temp-file use in `code/api/src`) |
| PostgreSQL (external to the cluster) | every server-side record | location `OWNER TO CONFIRM`; encryption at rest `OWNER TO CONFIRM` (nothing in the repo); the API connects with a role limited to `SELECT, INSERT, UPDATE, DELETE` (docs/DEPLOY.md "Database roles") |
| Keycloak (realm `lotties.app`, `https://auth.lotties.app`) | sign-in accounts | runs in the same home lab cluster (its own namespace), shared with the owner's other apps (docs/DEPLOY.md "Multi-theme"); realm isolation, registration fields, email verification, OTP, brute-force protection and event logging: `OWNER TO CONFIRM` |
| Traefik (external ingress) and cert-manager | TLS termination, routing | `https://lotties.app` routes `/api` to the API and the rest to the web app; HTTP redirected to HTTPS; certificate from Let's Encrypt via DNS-01 at Cloudflare; Traefik access logs on/off and retention `OWNER TO CONFIRM`; **Cloudflare is a full reverse proxy** (confirmed 2026-11-15: response headers show `server: cloudflare`), so all traffic including health data passes through Cloudflare's network before reaching the home lab — disclosed in the privacy policy and `dataFlows.ts` as of this update |
| Container registry (the owner's private Harbor; `REGISTRY` in deploy/homelab/.env) | container images | no personal data |
| GitHub | source code, CI | no personal data from the app ("Report a problem" prefills four technical values, section 15); issues are public |
| The user's device | offline copy and session | section 4 |
| Backup files | `pg_dump` copies | taken by the owner before deploys that apply a migration, kept until the owner deletes them; location, encryption and any other backup (database server snapshots) `OWNER TO CONFIRM` |

Hosting: everything Lotties runs (web app, API, Keycloak) is in the owner's home lab Kubernetes cluster (k3s),
not on a cloud provider. Country and physical site: `OWNER TO CONFIRM`.

## 2. Inventory by category

Legend for "Basis" (proposed, `OWNER TO CONFIRM` with a lawyer): **Contract** = LGPD art. 7, V (performance of the
service the user asked for); **Consent-H** = art. 11, I (specific consent for sensitive/health data); **Consent** = art. 7,
I; **LI** = art. 7, IX (legitimate interest, never for sensitive data); **Legal** = art. 7, II / art. 11, II, a.

| # | Category | Data (from the code) | Purpose | Basis | Who sees it | Retention | Delete | Export |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Sign-in account (Keycloak) | the registration fields of the realm (by default username, email, first and last name) and the password (Keycloak keeps a salted one-way hash; it never stores plain passwords), sessions (Keycloak records IP and user agent of each session), login events if enabled | sign-in on every device | Contract | the owner as Keycloak admin; nobody in the app | until the account is deleted | in-app deletion removes it when `AUTH_ADMIN_CLIENT_ID/SECRET` are set: the home lab kit passes them from `deploy/homelab/.env` (G5, resolved in the kit); whether the owner has created the client and set them in production `OWNER TO CONFIRM` (docs/KEYCLOAK-ACCOUNT-DELETION.md). Without them, or when Keycloak fails, the app says so before and after the deletion and the owner removes it by hand | not in the app (Keycloak account console, if enabled) |
| 2 | Lotties user row (`users`) | internal id, OIDC issuer and `sub`, display name (from `name`/`preferred_username`/`nickname`, never an email: `Domain/Users/ExternalIdentity.cs`), created time; the email claim is never read (`Api/Authentication/OidcClaims.cs`) | link records to the account; show the name to co-members | Contract | members of the user's babies see the display name | forever as an anonymized row after deletion (issuer `urn:lotties:deleted`, name "Former member", `deleted_at`) so shared babies keep their history | `DELETE /me` | no |
| 3 | Baby profile (`babies`) | name, birth date, vaccine network (`public`/`public+private`), gestational age in weeks, mother's RSV vaccination in pregnancy (`unknown/yes/no`: health data of the mother, a third person), the family's bottle limits (minutes a formula / breast milk bottle may be used, `null` = the CDC default; design 50, reviewed 2026-11-28: a feeding setting in an existing row, no new recipient, flow or log, policy unchanged). No sex/gender field, no photo | the product, the vaccine schedule | Contract; Consent-H for the vaccine profile | every member; a Doctor sees name and birth date always, the vaccine profile only with the `vaccines` section and the bottle limits only with `daily_log` (`Domain/Babies/SectionView`) | until the baby is erased | erased with the baby (account deletion when alone; there is no "delete baby" for a shared one) | Hub > Export data (Owner, Parent) |
| 4 | Daily records (`events`, `event_types`) | feeds (method, side, amounts prepared and drunk, formula), sleep (kind, pauses), diapers, baths, tummy time, outdoor, crying/fussy spells, milestones (custom text), nail trim, skin care, nasal suction, breast pump, free-text notes (2000), custom types and their fields, `createdBy` | the product: log, sync, summaries, predictions (computed, never stored, `Domain/Predictions`) | Contract | every member by role; Doctor with `daily_log` only, medication events only with `medications` | until deleted; a deleted entry stays as a soft-deleted row with its content (`deleted_at`) until the baby is erased; there is no purge | entry delete (soft); baby erase | Hub > Export data; Settings > Download my data (device copy) |
| 5 | Health records | medications (name, dose, notes, catalog link), prescriptions (dose rules, schedules, indication, instructions, prescriber text, doctor provenance), medication doses (as events), temperature, symptom, belly pain, spit-up, teething, measurements (weight, length, head), vaccinations (vaccine, dose, date, network, clinic, lot, administered by, notes), appointments (title, type, time, place, doctor name, notes, outcome, reminder offsets), formulas (with the minutes the label allows after the feeding starts, typed by the family, design 50) | the health log, schedules computed from what the family entered, reminders | **Consent-H** (sensitive data, art. 11; about a child, art. 14) | every member by role; Doctor per section (`daily_log`, `growth`, `medications`, `vaccines`, `formulas`), never appointments | as row 4 | as row 4 | as row 4 |
| 6 | Care providers (`care_providers`) | name, specialty, registration council/number/region, clinic, address, phone, WhatsApp, email, website, notes, favorite: **data about third persons** entered by the family | contact directory, fill appointments | LI of the family / Contract (`OWNER TO CONFIRM`) | Owner, Parent, Caregiver, Viewer (`BabyReadFamily`); never a Doctor | until the provider is deleted (soft, kept) or the baby is erased | soft delete in the app; erased with the baby by account deletion (gap G1, resolved); on a baby others keep, the ones she added stay for the family under "Former member" | Hub > Export data |
| 7 | Notes (`baby_notes`) and reads (`note_reads`) | author, kind note/recommendation, visibility shared/private, body (4000); first read time per member | doctor-family communication | Consent-H (part of the doctor sharing) | shared: every member; private: only the author (filtered in the SQL of every read, `EfNoteRepository`) | until deleted (soft) or the baby is erased; a removed doctor's notes stay | author deletes; account deletion deletes the user's private notes, keeps shared ones under "Former member" | Hub > Export data (shared notes and the exporter's private ones) |
| 8 | Prescription proposals (`prescription_proposals`) | a doctor's suggested prescription, status, decline reason (parent's words), decision | doctor suggestions | Consent-H | Owners, Parents and the author doctor only | never deleted (decided proposals are immutable) until the baby is erased; pending ones of a deleted account are deleted | baby erase | not in the export (by design) |
| 9 | Professional profile (`professional_profiles`) | display name, specialty, registration number (self-declared, `verified` false; nothing in the app checks it) | families know who their doctor is | Contract | members of the babies she follows (via notes, measurements, provenance), Owner in Members | until account deletion | account deletion (also from `/doctor/settings`) | `/doctor/settings` > Account and data > Download my data: the profile, the notes and proposals she wrote, the measurements she recorded |
| 10 | Memberships, invites, doctor scopes | role per baby, joined time, doctor sections; invites: SHA-256 of the token only (`Domain/Babies/InviteToken.cs`), role, creator, expiry, accepted by/at. **No email is stored for invites**: an invite is a link the inviter shares herself | sharing | Contract (Consent-H for a Doctor invite: the consent line names the sections, docs/design/19 section 8) | Owner manages; members list for family roles | memberships until leave/removal; invites kept (hash) also after use or expiry, until the baby is erased | leave, removal, account deletion (unaccepted invites of the user) | no |
| 11 | Doctor access log (`access_log`) | doctor user id, role, `view`, time (at most one per hour per doctor and baby; also per listed patient of `GET /doctor/patients`) | transparency to the Owner | LI / Legal (accountability) `OWNER TO CONFIRM` | Owner (newest 50) | **kept with no expiry** (gap G4) | erased with the baby | no |
| 12 | Push subscriptions (`push_subscriptions`) | Web Push endpoint (a capability URL of the browser vendor), `p256dh`/`auth` keys, locale, device label ("Chrome on Android"), created/last seen/last success, failures, revocation | reminders | Consent (device opt-in) | the user (own device list) | revoked after 90 days unseen, hard-deleted 30 days after revocation (`NotificationRules`); revoked on logout | turn off; logout; account deletion | no |
| 12a | Silent push devices (`silent_push_devices`, migration `SilentPushDevices`, 2026-11-11, policy 13 for the Android app, policy 14 (2026-11-12) for the iOS app, docs/design/37b-widget-silent-push.md; **off by default, behind `SilentPush:Enabled`**) | per iOS or Android app install: internal user id, channel (`apns`/`fcm`), the push token (APNs device token as lower-case hex, or FCM registration token; at most 512 characters, never returned by the API or logged), its SHA-256 (lookup), the APNs environment (`production` for TestFlight and App Store builds, `sandbox` for an Xcode debug run; null for FCM), created/last seen/last sent, consecutive failures, revocation time and reason. **No** device name, model, OS version, locale or IP | to tell the family's other app installs that a baby's records changed, so that their widgets update | Contract (art. 7, V), owner decisions 2026-11-11 and 2026-11-12 (section 18). The lawyer was asked to confirm two points, no answer yet: that the timing of a push (it hints that the family logged something then) does not make the token health-related data, and that art. 7, V covers the transfer to Apple and Google | nobody: the server only; the API returns the id, channel and dates to the person who registered it | revoked when the app reports no widget left, at sign-out, on an APNs 410 or `BadDeviceToken`/`DeviceTokenNotForTopic` answer or an FCM `UNREGISTERED` answer, after 10 failed sends in a row, beyond 10 per account (least recently seen), or when not renewed for 60 days; revoked rows deleted 30 days later (`SilentPushRules`) | sign-out (`DELETE /push/devices/{id}`); account deletion (`EfAccountDataEraser`, `AccountErasureTests`) | no |
| 13 | Notification settings and preferences | IANA time zone (a hint of region), quiet hours, show-names, per-baby kinds and leads | reminders at local time | Consent | the user | until changed or account deletion; preferences cascade when leaving | account deletion | no |
| 14 | Delivery log and actions | delivery id, user, baby, kind, base key (ids), times, status, attempts, HTTP status, action token hash; snooze/dismiss rows | reliability, dedupe, snooze | LI | nobody in the app | deliveries 14 days, actions 7 days after last change (`NotificationHousekeeping`) | account deletion | no |
| 15 | Voice assistant settings (`user_assistant_settings`) | default baby id; `say_baby_name` (bool, default false: whether answers may say the baby's name, policy version 7, migration `AssistantSayBabyName`); `say_medicine_names` (bool, default false: whether answers may say the names of the family's medicines, never an amount, policy version 8, migration `AssistantSayMedicineNames`) | Alexa and MCP commands | Consent (linking) | the user | until changed or account deletion | account deletion; cleared when the baby is erased | no |
| 16 | Shared medicine catalog | products a user adds (name, form, ingredients) become instance-wide; `created_by` stored, never returned (`Application/Catalog`) | catalog | LI | every user sees the product, not who added it | kept; `created_by` cleared by account deletion | not by the user | no |
| 17 | API logs (stdout) | user id, baby id, record ids, event type id, role, doctor scopes, counts, result and error codes, invite ids, correlation ids, exception types; export/import audit lines (user, baby, counts, checksum). **No** IP address, request line, payload, names, notes, tokens, push endpoints, address search text (HTTP client logging for address lookup is `None`; `Microsoft.AspNetCore` at `Warning`, so no request logging; no `EnableSensitiveDataLogging`) | operate, debug, audit | LI | the owner (cluster access) | kubelet rotation by size unless a collector keeps them `OWNER TO CONFIRM` | not by the user | no |
| 18 | Web server and proxy logs | nginx: client IP (forwarded), time, path, status, user agent (static and page requests only: the Ingress sends `/api` to the API directly). Traefik: whatever its access log is set to, possibly the `/api` request lines with query strings (address search text) | operate, security | LI | the owner | nginx lines (and every other pod log, API stdout included) in the cluster's Loki: 7 days (`retention_period: 168h`, compactor retention on, no per-tenant override; the oldest line was 7 days old on 2026-11-06). Traefik's own log retention `OWNER TO CONFIRM` | no | no |
| 19 | Backups | full `pg_dump` (everything above), taken before migration deploys and on a scheduled basis; encrypted offsite copies (e.g. Backblaze B2); UPS protects the server against power loss | recovery, resilience | LI (copies follow the bases of their data) | the owner | until the owner deletes them; deleted data may persist in them | owner | no |
| 20 | Exported files | the per-baby backup (readable JSON, unencrypted, no account ids: stand-ins) and the device JSON | portability | Contract | whoever holds the file | outside our control | user | is the export |
| 21 | Cry monitor (2026-10-24, section 12) | **on the device only**: the microphone signal while the monitor page listens, analysed in memory (AudioWorklet and a worker) and discarded at once, never recorded, stored or sent; **saved**: fussy spells with `auto_detected` (rows of category 4) and the parent's `cry_confirmed` answer; **device**: the consent (`{version, at}`) and the sensitivity | notice crying, log it, alert opted-in family members | Consent-H (specific, per device, art. 11, I and art. 14, §1) `OWNER TO CONFIRM` with the lawyer | the spells as row 4; nothing of the sound reaches anyone | spells as row 4; consent until withdrawn or sign-out | withdraw on the page; spells as row 4 | spells as row 4 |
| 22 | Measurement unit setting (`user_unit_settings`, 2026-10-25, policy 6, docs/design/37-measurement-units.md) | one text value per user (`auto`, `metric` or `us`) and the time it changed; not sensitive, no baby data | show, say (voice) and accept amounts in ml or fl oz, kg or lb, cm or in, degrees C or F; storage of every record stays metric | Contract (the service the user asked for) | the user | until changed or account deletion | account deletion (`EfAccountDataEraser`, a rule and a fixture row in `AccountErasureTests`); never in the baby backup file | no |
| 22a | Feeding settings (`user_feeding_settings`, 2026-11-01, docs/design/20-feeding-amounts.md section 3) | one boolean per user ("Time bottle feedings") and the time it changed; not sensitive, no baby data | lets the web and the voice assistants start a bottle as a timer the same way | Contract (the service the user asked for) | the user | until changed or account deletion | account deletion (`EfAccountDataEraser`, a rule and a fixture row in `AccountErasureTests`); never in the baby backup file | no |
| 23 | Consent records (`user_consents`, `user_consent_history`, 2026-10-27, policy 9, docs/design/38-consent-and-terms.md) | per person and kind (`core`, `push`, `alexa`, `mcp`): internal user id, the consent version (the pair terms version + policy version), when it was given or withdrawn, the language of the text she read and, for the core consent, the capacity she declared (the child's parent or legal guardian, or an adult they authorised); an append-only history line for each grant or withdrawal. **No IP address, no device data**; not baby data | to show that a person consented to the terms and the policy before any baby data was reached, to ask again after a material change, to keep the optional choices (reminders, Alexa, AI assistants) | Legal / Contract (proof of the consent that is the basis of the health data: art. 11, I, art. 14, §1; `OWNER TO CONFIRM`) | the person herself (`GET /me/consents`, Settings > Privacy and data); the server uses the core record to gate every baby route | until the account is deleted (a minimal proof kept after deletion is a question for the lawyer, docs/PRIVACY-LAWYER-BRIEF.md) | erased by account deletion (`EfAccountDataEraser`, rules in `AccountErasureTests`) | shown in Settings > Privacy and data; a request to the contact |
| 24 | Caregiver rest estimate (`user_rest_settings`, `user_rest_mornings`, 2026-10-30, policy 10, docs/design/41-caregiver-rest.md; **off by default for everyone**) | per person: on/off, time zone, work windows, night window, two minute values; optionally one "I am up" time per night. The **estimate is not data held**: the server computes it on request from the baby's log (rows of categories 4 and 5), returns it only to the caller and stores it nowhere. It can say when an adult works and rested, so it may be read as health-adjacent | show the person, and only her, a rough range of when she may have rested | Consent (art. 7, I; art. 11, I if read as health data) given by the person's own toggle, `OWNER TO CONFIRM` with the lawyer whether a separate explicit consent is needed (doc 41 sections 6 and 10 item 5) | the person herself only; never another member, the Owner, a Doctor, an assistant (Alexa, MCP), the backup file, the sync or a log line; no third party, nothing leaves our infrastructure | until changed, deleted by the person, or account deletion | `DELETE /me/rest-settings` (settings and every morning answer); account deletion (`EfAccountDataEraser`, rules and fixture rows in `AccountErasureTests`); never in the baby backup | no |
| 25 | Own database connection (`data_stores`, `babies.data_store_id`, `babies.store_epoch`, 2026-11-07, policy 13, docs/design/47-bring-your-own-database.md; **off by default, behind `Stores:Enabled` and `Stores:Allowlist`**) | per Owner account: the provider label she types, the sealed descriptor (host, port, database, the app and migrator user names and passwords, an optional CA certificate; AES-256-GCM envelope, data key wrapped by a key from a Secret, `ConfiguredKeyWrapper`/`StoreCredentials`), state, schema version, last check time and coarse result; per baby: the store pointer and a sync epoch. No baby record. The baby's care records (design 47 D2) then live in **her** database, schema `lotties` | read and write that baby's records in the database she chose; tell her when it is unreachable | Consent (art. 7, I; art. 11, I) given by the Owner with the optional consent `byo_database` before a descriptor is saved (`403 byo_consent_required` otherwise); `OWNER TO CONFIRM` with the lawyer (brief item 19) | the Owner sees the label, state and check result (`GET /babies/{id}/data-store`), never the host, user, database, password or CA; the API opens the descriptor to connect; **the operator holds the key and can open it** | until the store is removed or account deletion | `DELETE /babies/{id}/data-store`; account deletion (`AccountErasureTests.Rules` for `data_stores`); never in the baby backup file | no (the Owner removes it) |
| 26 | Prediction accuracy outcomes (`prediction_outcomes`, control migration `AddPredictionOutcomes` 2026-11-18, data chain migration `AddPredictionOutcomes` 2026-11-25, policy 16, section 20) | per estimate: id, baby id (no key, no account id), entry type key, `predicted_at` (for a row the API records, the anchor time again, not when the estimate was made; for a backfill row, the start of the entry it was worked out at), the anchor time it counted from, the expected next start, engine version, sample count, age band and day phase (enum names), and once resolved the actual next start, the absolute error in minutes and `resolved`; since policy 24 (migration `AddPredictionVerdicts`, docs/design/54-prediction-verdicts.md) also the predicted window (`earliest_next_start`, `latest_next_start`), for a feeding the predicted bottle amount range (`amount_low_ml`, `amount_high_ml`), and once resolved the signed window error, the verdict (`hit`, `miss`, `not_scored`) and, for a finished bottle, the amount drunk, its signed error and its verdict; two nullable flags (`is_retrospective`, `is_top_up`) that only the backfill tool may fill | measure how close the estimates come to the real next entry (and, behind `PredictionOptions:BlendingEnabled`, off, weigh the baby's own estimates) | Contract; Consent-H for an estimate about a health entry (a medicine dose type) | nobody in the app (no route returns them); the operator through the database | policy 17: each time a new row is recorded for the baby, all her rows anchored more than 180 days ago are deleted (`OutcomeRetentionDays` 180 in production, section 20); no job, so otherwise until the baby is erased (account deletion, demo cleanup); deleting an event does not delete them; an edited start time removes resolved rows anchored at the old time | `EfAccountDataEraser` (built-in), `IStoreRecordCopier.WipeAsync` (own database, opt-in) | not in the backup file or the device export (derived data; on request, section 20) |
| 27 | Community prediction aggregates (`community_prediction_aggregates`, control migration `AddCommunityPredictionAggregates` 2026-11-19, section 20) | per (age band label, type key, phase, ISO week, engine version): count, sums and percentiles of the absolute error; no baby, family or account id | community prior accuracy (planned) | none yet: **not filled** (the aggregator is not registered or called) | nobody | n/a (empty) | n/a | n/a |

## 3. Third parties and requests that leave our servers

| Recipient | What leaves | Trigger | Country / transfer | Built and deployed |
| --- | --- | --- | --- | --- |
| Browser push services: Google FCM (Chrome, most Android browsers), Mozilla autopush (Firefox), Apple (Safari, Home Screen web apps), Microsoft WNS (Edge) | the endpoint (chosen by the browser), an encrypted payload (RFC 8291 `aes128gcm`: ids, kind, time, language, action token, names only with show-names) they cannot read, TTL/urgency/topic (opaque hash) headers, timing and size; the VAPID subject (the operator's contact, not user data). The text is rendered on the device from the bundled `push.*.json` | the user turns notifications on per device | the vendors' own infrastructure, mostly outside Brazil | built; deployed when the three `PUSH_VAPID_*` values are set `OWNER TO CONFIRM` |
| Google Firebase Cloud Messaging (Android app: the widgets' silent push, section 18) | the FCM registration token and a content-free data message `{"lotties":"sync","v":"1"}` (priority normal, TTL 1 hour, collapse key `lotties-sync`); the timing of each push (at most one per baby every 5 minutes by default) and the Firebase project. **No** baby id, name, entry, count or time of an entry. The server authenticates with a Firebase service account (OAuth token from `oauth2.googleapis.com`) | only in the Android app, while a Lotties widget is installed (the app checks at every launch and resume) and after `GET /push/silent/status` says silent pushes are on | Google's infrastructure, mostly outside Brazil | built behind `SilentPush:Enabled` (on in production only once policy 14 is live); Android receive path built (compiled and unit-tested, not run on a device) |
| Google Firebase (Android app only: the Firebase Messaging library inside the app, through Google Play services) | when the app first asks for the token (FCM auto-init is off; the app asks only after the status says on and while a Lotties widget is installed): the library registers this install with Firebase Installations and FCM, sending, per Firebase's documentation (not observed on a device), a Firebase installation id, the app's package and Firebase app id, and app, Android and library versions; afterwards Google delivers the content-free message above. Not sent by a build without `google-services.json` | from the Android app, at a launch or resume with a widget installed | Google's infrastructure, mostly outside Brazil | built (Android, 2026-11-11); inert until the release build has the `ANDROID_GOOGLE_SERVICES_JSON_BASE64` secret and the flag is on |
| Apple Push Notification service (iOS app: the widgets' silent push, section 18; policy 14) | the APNs device token and a content-free background push `{"aps":{"content-available":1},"lotties":{"v":1,"t":"sync"}}` (`apns-push-type: background`, priority 5, expiry 1 hour, topic the app's bundle id `app.lotties.app`), to `api.push.apple.com`, or `api.sandbox.push.apple.com` for a `sandbox` token; the timing of each push (at most one per baby every 5 minutes by default). **No** baby id, name, entry, count or time of an entry. The server authenticates with an APNs auth key (ES256 provider token). The iOS app has no push library: it asks iOS for the token (`registerForRemoteNotifications`, no permission prompt, background pushes need none) | only in the iOS app, while a Lotties widget is installed (home or lock screen; the app checks at every launch and resume) and after `GET /push/silent/status?channel=apns` says silent pushes are on | Apple's infrastructure, mostly outside Brazil | built behind `SilentPush:Enabled` (on in production only once policy 14 is live; the production Secret already holds the APNs values, so the flag turns this channel on too); iOS receive path written without Xcode, never run on a device; a build that registers also needs the Apple provisioning of design 37b section 10. Native reminders over APNs/FCM (docs/design/19-native-push.md) are design only |
| Amazon (Alexa) | inbound: Amazon records and transcribes the voice; Lotties receives intent, slot values, locale, request ids and the account-linking token (validated like the web's tokens). **Outbound: the spoken answer**, which (policy version 7, data minimisation) carries **no baby name unless the parent turns on `sayBabyName`** (Settings > Voice assistants, off by default) **no medicine name unless the parent turns on `sayMedicineNames`** (and never an amount, dose, unit, schedule or interval), **no free text or names of people** (no appointment title, formula name, note) and **no data about a doctor or clinic** (name, clinic, location, notes, phone, address, e-mail, registration) except the **specialty code** of the next appointment ("with a pediatrician") when the typed specialty is a known one (policy version 8), and can contain what was just logged by voice (a bath, a temperature reading as a number, a symptom or milestone from a built-in list, belly pain level, "a medication dose was given", as said, never judged), the count of the family's own medicine reminders that are due and the time of the next one (always with "these are reminders of the medicines you registered in Lotties, not recommendations from Lotties"), and can contain feed/sleep times and durations, diaper counts, the next appointment's date and time (and its kind only when it is a built-in coded kind), due vaccine names (the published schedule's), and (policy version 5) answers worked out from the log by the same Domain functions the app uses: the expected next nap window, feed and diaper change (clock times), the average diapers a day over the last complete days, the average and last of the last five bottles (ml), sleep minutes and naps so far today, the last diaper, and for "why is she crying" the top likely causes (hunger, sleepy, diaper, gas) with the logged facts behind each (minutes since the last feed or diaper, awake time, usual gaps) and always the red-flag sentence. Nothing is stored by Amazon on our side, no new field is sent to anyone but the spoken text. The MCP adapter returns the same facts as JSON to the AI provider the user connects (docs/MCP.md). Amazon also holds the Keycloak tokens of the linked account (confidential client `lotties-alexa`). Not logged by the API: body, slots, tokens, Amazon user/device ids. **Echo Show night panel (design 42, 2026-11-01): reviewed, no new data flow**: the screen shows the same facts as the spoken answers (last feed / diaper times, sleep status, the expected next feed and nap as estimates), built from the same read commands, under the same name rules (no baby name unless `sayBabyName`, no medicine, no free text, no medication tile), sent to the same recipient (Amazon, to the user's own device); the policy text, `legal/dataFlows.ts` and the version are unchanged. The only difference is operational: the screen can stay on in a room for longer than a spoken answer, which the owner decides by launching it | the user enables the skill and links the account | United States (Amazon) | built; **off** (`Alexa__Enabled` is not set in the home lab kit) |
| BrasilAPI, ViaCEP (CEP), OpenStreetMap Nominatim (text) | only the CEP digits or the typed text, from the server's IP, with `User-Agent: Lotties-baby-tracker/1.0 (+repo; ContactEmail)`; never a baby, user or the client's IP | the user presses "Find address" in the provider sheet | ViaCEP and BrasilAPI are Brazilian services (hosting location not checked); Nominatim is run by the OpenStreetMap Foundation (United Kingdom) | built; on by default (`AddressLookup:Enabled` true; `ContactEmail` not set in the kit) |
| Amazon S3 (`s3.amazonaws.com/echo.api/`) | a GET of Amazon's public signing certificate | Alexa requests | | only with Alexa on |
| Google Maps, WhatsApp, phone/email apps, calendar apps, the share sheet | what the user's own tap sends: "Open in maps" = Google Maps search of the provider's address (`providers/providerModel.ts`), WhatsApp `wa.me/<digits>`, `tel:`, `mailto:`, `.ics` export, invite links and backups shared by the user | the user taps a link or shares | the chosen service | built |
| Keycloak SMTP relay (Brevo or another) | the account's email address and Keycloak's messages (verification, password reset) | Keycloak account emails | depends on the relay | **not confirmed**: only `configure-realm-smtp.sh` (generic) and docs/DEPLOY.md mention Brevo as one option `OWNER TO CONFIRM` |
| Apple App Store, Google Play | store downloads; aggregate statistics and crash reports the platforms share with developers when the user's device settings allow it | installing the native app | Apple / Google | apps not published yet |
| GitHub | nothing sent by Lotties itself; a person who opens the repository or writes an issue is under GitHub's terms (issues are public). Since policy version 11 (2026-11-03): tapping "Report a problem" (footer, Hub > About) opens the repository's bug form with four technical values in the URL query, so GitHub receives them when the page loads: app version, platform (`Web browser` / `iOS app` / `Android app`), UI language, and the route path with every segment that is not a plain route word replaced by `:id` and the invite token removed (`landing/outboundLinks.ts` `withIssueForm`, `issueScreen`; `useProblemReportUrl.ts`). No account, baby, name, record, token or query string; nothing is posted until the person submits the form (section 15) | user action | United States | built; only when `VITE_ISSUES_URL` or `VITE_REPO_URL` points at a github.com new-issue page |
| Let's Encrypt, Cloudflare (DNS) | certificate issuance (no user data); DNS | infrastructure | | Cloudflare proxying `OWNER TO CONFIRM` |
| Origin marker of assistant writes (2026-10-25, policy 5) | the event payload members `via` / `updated_via` = the adapter name (`alexa`, `mcp`), no text, id or token | marks entries made by voice or AI in the app | no new data flow: it is part of the event the user already stores and syncs; the deletion request adds `delete_requested_via` (adapter name) and `delete_requested_at` (a time) to the same event, nothing else | stored with the event | with the event | with the event |
| AI assistants through an MCP server | the tool results (text and structured JSON) of the facts the assistant asks for, to the provider of the client the user connects; since policy version 7 with **no baby name unless `sayBabyName`** and no free text or names of people (same rule as Alexa, docs/design/32-assistants.md section 7); since version 8 no doctor or clinic data but the specialty code, the logging tools take only the built-in options of each field, and there is no medication tool (a medicine name would only be in a result with `sayMedicineNames`) | the user connects a client and grants `lotties.read` (and `lotties.write`) | the provider's (for Claude: Anthropic) | built; **off** unless `Mcp__Enabled` is set (docs/MCP.md) |
| The database provider the Owner chooses (Supabase, Neon, any PostgreSQL host; **named by the user, not by Lotties**) | the baby's care records (design 47 D2: events, custom event types, medications, prescriptions, formulas, appointments, care providers, vaccinations, measurements, notes, proposals, note reads), written and read by the API with the Owner's least-privilege roles; the TCP/TLS connection from the API's address. The phone never connects to it | the Owner connects a database for a baby and gives the `byo_database` consent (section 17) | the provider's, in the region the Owner picked (may be abroad, art. 33) | T3/T4 built on `main`; endpoints (T6) on a branch; move in/out (T7) not built; **off** (`Stores:Enabled` false by default) |
| Community insights: opt-in pooled statistics (includes the bottle amount aggregate of docs/design/10 phase 2) | nothing | **not built** (section 11, docs/design/34-community-insights.md) | none planned (own servers) | no |

Analytics, telemetry, ads, crash SDKs, third-party fonts and CDNs: **none**. Evidence: no such dependency in
`code/web/package.json`, `code/mobile/package.json` or the API projects (the landing test
`LandingPage.test.tsx` "claims no tracking only while the web app has no analytics or telemetry dependency" enforces it
for the web); the web CSP (`code/web/nginx.conf`) is `default-src 'self'; script-src 'self'; font-src 'self';
img-src 'self' data:; connect-src 'self' <OIDC origin>`, and the native build has the same policy in a meta tag
(`code/web/native-csp.ts`); `index.html` loads only own files; the Fraunces font ships in the bundle
(`@fontsource-variable/fraunces`); the Keycloak theme loads only its own files (no external URL in
`code/keycloak-theme/src`). Native apps request `android.permission.INTERNET` and, for the experimental hands-free voice
test only (section 21, off by default), `android.permission.RECORD_AUDIO`; the iOS `Info.plist` has only the microphone
and speech recognition usage descriptions of that test (localised in `InfoPlist.strings`; no camera, photos, location or
contacts). Both are asked for only at a tap to speak, after the person turned the test on. No photo or file of the baby is
collected anywhere.
The web app asks for the microphone only for the cry monitor (section 12), when a person starts it; its model and WASM
are served by our own web container (`/models/cry/`), so no third party is contacted at run time.

## 4. On the device (web, installed PWA, native WebView)

| Storage | Keys / content | Cleared by |
| --- | --- | --- |
| IndexedDB (Dexie), one database per account (name from issuer + `sub`) | babies, event types, medications, events, prescriptions, catalog products used, latest weights, formulas, appointments, notes, proposals, note reads, vaccinations, vaccine schedules, care providers, age norms, the outbox of unsent changes, sync cursors | sign-out and account deletion (after the unsynced-changes warning, `session/endSession.ts`), leaving a baby purges it |
| `localStorage` (per account entries) | the OIDC user (`oidc-client-ts`: id, access and refresh tokens, profile claims incl. name and email), selected baby, cached predictions per baby, last used values (amounts, medication ids), pinned presets, dismissed cards, nap guidance, last seen, push opt-in record, reminder prompt time, Hub usage counts, doctor dashboard ids (recents, last section), the cry monitor consent (`lotties.cry-monitor.consent`: version and time), in the Android app the server id of this install's silent push registration (`lotties.silentPushDevice`, no token; sent as the header `Lotties-Push-Device` so the server does not ping the phone that made a change) | sign-out (`session/deviceState.ts`); the consent also by "Withdraw consent on this device"; the silent push id also when no widget is left or the server says silent pushes are off |
| `localStorage` (device preferences) | language, theme, night view, ring view, cry monitor sensitivity (`lotties.cry-monitor.sensitivity`) | stay until site data is cleared |
| Service worker runtime cache `lotties-cry-assets-*` | the cry monitor's model and WASM (our own files, no personal data) | a new model or MediaPipe version, site data clearing |
| `localStorage` (before sign-in) | the pending invite token (`baby-routine.pending-invite`: the token and its expiry, at most 24 hours) while a sign-in or sign-up round trip runs, so it survives a sign-up that continues in another tab of the same browser; never in a URL query or the sign-in state, sent only in the body of `POST /invites/accept` (`invite/inviteToken.ts`). Since 2026-12-11; before, `sessionStorage` | used once at `/invite`, whatever the answer; expiry; sign-out (`session/endSession.ts`) |
| `sessionStorage` | the doctor landing flag; a pending invite token an earlier release parked there (read and removed on use) | tab close |
| Service worker caches | the app's own files (precache) only; no API response is cached (`pwa/sw/sw.ts`: navigation route only, `/api` denied) | updates, site data clearing |
| Cookies | the app sets none; Keycloak sets its session cookies on its own origin (in the system browser for the native apps) | Keycloak logout, cookie clearing |

> **Policy wording updated (2026-12-15, policy 25, consent entry `2026-12-15.2`, minor).** The prediction accuracy records (row 26) are now also saved when a recent entry (started or ended in the last 24 hours) is logged, by any means, not only when someone opens the estimates (`PredictionCaptureService`, docs/design/54-prediction-verdicts.md section 7). No new kind of data and no new recipient. New use of data already held: the time zone of `user_notification_settings` (the writer's, else the single zone of the baby's family members, doctors left out) sets the local offset the engine reads day and night in; it is read, not copied into the record. With no single zone nothing is saved. "Accuracy of the estimates" in both languages says so.

> **Policy wording updated (2026-12-15, policy 24, consent entry `2026-12-15.1`, minor).** The prediction accuracy records (row 26) gained the predicted window, the predicted bottle amount range, the signed errors and the verdicts (docs/design/54-prediction-verdicts.md). The amount drunk is a copy of what the feeding entry already holds, kept under the same retention and erasure as the rest of the row; no new recipient, route or third party. "Accuracy of the estimates" in both languages now lists them.

> **Policy wording updated (2026-12-11, policy 23, consent entry `2026-12-11.1`, minor).** The pending invite token moved from `sessionStorage` to `localStorage` with a 24-hour expiry (row above). The policy ("Cookies and storage on your device") said "An invite link while you sign in, for a moment (session storage)"; it now says en "An invite link you opened, until you finish signing in or creating your account, for at most a day (local storage); it is deleted once used and when you sign out." and pt-BR "Um link de convite que você abriu, até terminar de entrar ou de criar a conta, por no máximo um dia (armazenamento local); ele é apagado depois de usado e quando você sai." (owner approved 2026-12-11). Minor, not material: it only makes a retention detail accurate (on the device, from the tab's life to at most 24 hours); no new data, recipient or purpose, nothing leaves the device.

Nothing on the device is encrypted by the app (browser and OS protections only); docs/DEPLOY.md "Token storage trade-off"
explains the token choice.

## 5. People who see a baby's data

- Roles (docs/SPEC.md "Roles and permissions", enforced per route on the server, `EndpointRoleMatrixTests`): Owner and
  Parent read and write; Caregiver logs and changes her own entries; Viewer reads; only the Owner edits the baby,
  invites, changes roles and reads the access log.
- Doctor: only the sections the Owner shares (`BabyScope:*` policies, fields of one section inside another's answer
  filtered by `SectionView`), never appointments, members, care providers, invites, the access log, reminders, export or
  import; her device keeps a lean copy and forgets revoked sections; every read writes an hourly access-log entry the
  Owner sees. Self-declared; registration not verified.
- Private notes never leave the database for anyone but the author.
- The owner of the service (as operator) has technical access to the servers, the database, Keycloak and the logs.
  `OWNER TO CONFIRM`: who else has administrator access to the home lab.

## 6. Deletion and export paths (verified)

- Entry delete: soft (`deleted_at`), the full row stays hidden until the baby is erased. There is no purge job for soft
  deletes (only push housekeeping exists).
- Leave a baby / removal: membership and preferences go; what she wrote stays.
- Account deletion (`DELETE /me`, `EfAccountDataEraser`): babies with no other member are erased with note reads,
  notes, proposals, access log, appointments, care providers, vaccinations, formulas, measurements, events,
  prescriptions, medications, custom event types, invites, notification actions, deliveries, preferences, members and
  the baby row; on kept babies her note reads, private notes, pending proposals, unaccepted invites, preferences and
  membership go, and what she added for the family stays under the anonymized row; then her deliveries, actions, push
  subscriptions, notification settings, professional profile, assistant settings, unit setting, feeding settings, rest settings and morning answers, consent records and history, and the `created_by` of catalog
  products she added; her consent records and their history, the user row is anonymized. Every column of the model that points at a baby or a user has a rule
  in `code/api/tests/Lotties.Api.Tests/Endpoints/AccountErasureTests.cs` (model-driven: a new one fails the test), and
  the test erases a fixture with a row in every such table (alone on a baby; Owner, Parent, Caregiver, Viewer and
  Doctor on a baby others keep). Keycloak removal with the admin service account (wired in the home lab kit; the owner
  creates the client: docs/KEYCLOAK-ACCOUNT-DELETION.md); the answer says `removed`, `not_configured` or `failed`, and
  the app tells the user before and after.
- Export: Hub > Export data (`GET /babies/{id}/export`, Owner and Parent; complete, server-built, no account ids, other
  members' private notes excluded); Settings > Account and data > Download my data (what the device holds, any role);
  for a doctor, `/doctor/settings` > Account and data > Download my data (her professional profile, the notes and
  proposals she wrote and the measurements she recorded; never the patients' records). Caregivers, Viewers and Doctors
  have no complete export of a baby (by design, docs/design/24 section 1): their access right is served by the screens
  and a request to the contact.

## 7. Children

All baby data is about a child under 12 entered by an adult (parents, people they invite, a doctor they invite). LGPD
art. 14 asks for processing in the child's best interest and, for consent, a specific and highlighted consent of at
least one parent or legal guardian (art. 14, §1). As we read it, ANPD's Enunciado CD/ANPD nº 1/2023 allows children's
data to be processed under the bases of art. 7 or art. 11 when the best interest prevails (lawyer to confirm). The app
does not check that the person who creates a baby is its parent or guardian, and asks no age of account holders.

## 8. Gaps found

| # | Gap | Where | Suggested fix (not done here: no API change in this task) |
| --- | --- | --- | --- |
| G1 | **Resolved** (branch commits `1fd2fe3` test, `e64abdd` fix). Confirmed real: the model-driven test `AccountErasureTests.Delete_AloneOnABabyWithARowInEveryTable_ErasesEverything` failed with `SQLite Error 19: 'FOREIGN KEY constraint failed'` (500) on `DELETE /me` for a user alone on a baby with a care provider; the eraser now deletes `care_providers` of erased babies and clears `products.created_by`. The other tables were already covered | `EfAccountDataEraser` | done; the rules table in `AccountErasureTests` keeps it complete |
| G2 | **Resolved** (branch commit `64cb824`): `/doctor/settings` has "Account and data" (`DeleteAccountSection variant="professional"`: the same preview and confirmation; the download holds only her own data; the privacy link stays in `/doctor`) | `doctor/PatientPages.tsx` `DoctorSettingsPage`, `account/exportProfessionalData.ts` | done |
| G3 | **Closed in the repository** (2026-10-27, docs/design/38-consent-and-terms.md): every person consents for herself on a screen before any baby data (the terms of use, the privacy policy, a declaration of being the child's parent or guardian or an adult they authorised); the record (user id, version, time, language, capacity; no IP) is kept in `user_consents` and `user_consent_history`; the API refuses every baby route with `403 consent_required` until it exists; reminders, Alexa and MCP wait for it too. **Still the lawyer's**: whether the texts and the "authorised adult" declaration are enough (docs/PRIVACY-LAWYER-BRIEF.md items 9 to 14); the Keycloak "Terms and conditions" action stays off | sign-up and first run | done; the lawyer reviews the texts |
| G4 | No retention limits for the access log, invites, soft-deleted records, anonymized users; backups undefined (pod logs are limited to 7 days in Loki since 2026-11-06, row 18) | DB, ops | decide periods, add purge jobs |
| G5 | **Resolved in the repository** (branch commits `4f22b5c` API, `3ab18ca` kit, `64cb824` web): the kit passes `AUTH_ADMIN_CLIENT_ID/SECRET` from `deploy/homelab/.env` into the Secret (both or none, checked by `deploy.sh` and at API start); `DELETE /me` answers `identity` `removed`/`not_configured`/`failed` and the preview `identityRemovable`, and the app says plainly before and after whether the sign-in account stays. **Owner still to do**: create the Keycloak client and set the two values (docs/KEYCLOAK-ACCOUNT-DELETION.md); until then production keeps the sign-in account and says so | Keycloak, `deploy/homelab/.env` | owner |
| G6 | **Closed in the repository** (2026-10-27): `consentVersions.json` lists every version of the terms and the policy as material or minor; a material change shows the consent screen again, a minor one a dismissible "policy updated" notice with a link (`PolicyUpdatedNotice`; dismissing stores the version seen on the device, per account) | web | done |
| G7 | No public `/delete-account` page (Google Data safety asks for a deletion URL) | web | until it exists, the policy's "Your rights" anchor explains the in-app path and the contact |
| G8 | The address search text can be in proxy access logs (the API itself never logs it) | Traefik | exclude `/api/v1/address/*` from access logs or drop query strings |
| G9 | nginx access log keeps client IPs and user agents (retention decided and checked: 7 days in Loki, 2026-11-06; the policy text does not state it yet, a material or minor `consentVersions.json` entry applies when it does); HSTS not set | web container, Traefik | state the 7 days in the policy if the owner wants it there; add HSTS middleware (deploy/homelab/README.md) |
| G10 | A removed doctor's notes stay; there is no way for her to export or delete them after removal | API | owner decision (docs/design/16 section 7) |
| G11 | The baby profile stores the mother's RSV vaccination (health data of another person) | `babies.rsv_maternal_vaccination` | mention it (done in the policy) |
| G12 | docs/design/09-push-notifications.md still says "design only, nothing implemented" in its header | docs | fix the status line |
| G13 | GitHub private vulnerability reporting (the default private contact) may be off | GitHub settings | enable it, or set `VITE_PRIVACY_CONTACT_EMAIL` |

## 9. Draft statements (docs/design/20-store-readiness.md section 4, before this change) that were not true

1. "Reminders pass through Apple's and Google's notification services (and your browser's), which see that a reminder
   was sent and its generic text": the built Web Push sends an **encrypted** payload of ids and codes; no push service
   sees any text (the device renders it), and the services are Google, Mozilla, Apple and Microsoft. Native APNs/FCM
   (where Apple/Google would see the text) is not built; the store apps have no push at all today.
2. "IP address, request line: reverse-proxy and API logs": the API logs neither; the web container's nginx log and
   possibly Traefik do.
3. "The legal basis is your consent when you create the account ... health data is processed with your specific
   consent": no consent step existed anywhere (G3, closed 2026-10-27 by the consent screen).
4. "We tell you in the app before a material change": no such mechanism existed (G6, closed 2026-10-27 by the consent
   versions, the consent screen and the notice).
5. "Security: ... backups [describe]": there is no backup routine, only manual `pg_dump` copies before migration
   deploys.
6. Data inventory "processors are the owner's own server and, for push, Apple and Google": incomplete: Mozilla and
   Microsoft (push), BrasilAPI, ViaCEP and Nominatim (address search) and Amazon (Alexa, which receives answers with the
   baby's data) were missing.
7. Apple App Privacy "Device ID (the push token)" and Google Data safety "Device or other IDs (push token)": the native
   apps collect no push token (no native push).
8. docs/ALEXA.md "Amazon processes the voice and Lotties receives only the intent and its values": true for the
   request, but the answer sent back to Amazon carries log facts (since policy version 7 the baby's name only when the
   parent turns on `sayBabyName`; never free text typed by people; since version 8 also no medicine name unless `sayMedicineNames`, no amount or dose ever, and no doctor or clinic data but a coded specialty).
9. "The sign-in account at Keycloak is deleted too": only with the service account, which production does not have
   (G5). The app's own "sign-in account ... deleted too" line in the deletion dialog was also unconditional; it now
   follows `identityRemovable`, and the policy says the app tells before the confirmation.

## 10. Keeping this current

`CLAUDE.md` now says: any change that adds a data flow or a third party updates `code/web/src/legal/` (content and
`dataFlows.ts`) and this audit. `code/web/src/legal/dataFlows.test.ts` fails when a curated credit
(`code/web/src/credits/curated.json`) has no privacy classification, when a classified recipient has no row in the
policy's sharing table, or when the two languages' tables differ.

## 10a. Internal project board (built 2026-10-24, off by default)

`/api/v1/board` (docs/design/36-project-board.md) is the owner's and the AI assistant's project tracker, not a feature
for families, so it is not in the public policy: it collects nothing from app users.

- **No baby data**: no table or route references a baby, a family or a record of the app; it is never shown in the app's
  shell, sync, exports or assistants. Items are project text (tasks, gaps, decisions, notes) written by the operator and
  the assistant.
- **Personal data**: only the author's `users` row id (which holds the Keycloak `sub`) and display name snapshot on
  items, history entries and API keys. No email, no IP address (API keys keep a last-use time and a counter only), no
  third party, no new outbound request.
- **Who sees it**: Keycloak users with one of the realm roles `lotties-board-reader`/`-writer`/`-admin` (assigned by the
  owner by hand, never by default) and holders of a board API key an admin created (only its SHA-256 is stored). The
  owner as operator, like every table.
- **Retention**: until the owner decides (soft-deleted items and revoked keys stay; no purge job; covered by G4). Lives
  in the same database and `pg_dump` backups; `GET /board/export` is a JSON copy without key material.
- **Deletion**: account deletion keeps the rows (they are the project's), clears the user links and replaces the name
  snapshots with "Former member" (`EfAccountDataEraser`; `AccountErasureTests.Rules` rule `Clear` for the three columns).

## 11. Planned flow: community insights (not built, 2026-10-23)

Status: **planned, not built, off everywhere.** No code collects, reads or publishes anything for it: there is no
consent table, no aggregation job, no statistics endpoint, no flag (checked: no code in `code/api` or `code/web`
combines records of different babies; the other `community`/`pooled` hits are the medicine catalog's
user-added products, row 16, and database connection pooling). The policy describes it in its own section
"Community insights (optional, not active yet)" / "Comparações com outros bebês (opcional, ainda não ativo)"
(`#privacy-community-insights`), so that families know before it exists; it is **not** a row of "What we collect"
(nothing is collected) but a separate `planned` table (caption "Planned, not collected today"). `dataFlows.ts`
`PLANNED_FLOWS` pins it (status `planned`, trigger `optIn`, off by default, consent by Owner or Parent only, no
recipients, minimum group size 20), and `dataFlows.test.ts` fails if the section loses its "not active yet" / "off
for everyone" wording while the flow is planned, if its planned table rows differ from the flow, or if it appears as
a data category.

What the text promises for the future, all to be true before activation (design: docs/design/34-community-insights.md):

| Promise in the policy | Design that delivers it (34) |
| --- | --- |
| a separate opt-in screen, never bundled; per baby; Owner or a Parent who confirms being parent or guardian; Caregiver, Viewer, Doctor cannot | section 3.1, 3.5 |
| a record of who, which baby, when, which text version | section 3.2 (`community_consents`) |
| legal basis art. 11, I and art. 14, §1 | section 8 |
| inputs: age in weeks, amounts, durations, counts, growth measurements, crying outcome and part of day; never names, birth dates, exact times, notes, photos, locations, providers, medicines, vaccines, symptoms, temperatures | section 4 |
| aggregates only, no copy of records, own servers, no recipient | section 5 (no staging table, in-memory) |
| at least 20 babies of different families per statistic; small groups left out | section 5 (k, dominance, suppression) |
| per-family weight limit, capped extremes | section 5 (per-baby cap, clipping, per-baby summaries) |
| fixed statistics, no queries; optional noise (differential privacy) | sections 5, 6 (static file, no query endpoint; O2) |
| no sale, ads, profiling or decisions | section 1 non-goals |
| open code, published list of statistics | sections 4 (catalog), 7 |
| anonymity strong but not absolute; RIPD before activation | section 8 (art. 12 analysis, RIPD outline) |
| results only as in-app comparisons; doctors' access unchanged | sections 3.4, 6 |
| withdrawal: next calculation excludes the baby; computed aggregates cannot be separated and are replaced; records never shared | section 3.3 |
| section updated, version raised and an in-app notice before activation | section 12; needs gap G6 (no in-app notice exists yet) |

Activation is a policy change of its own (docs/design/34 task T9): the section is rewritten from "not active yet" to
the final text, the flow gets status `active` and a data category row, `PRIVACY_POLICY_VERSION` is raised, this
section and docs/design/20 section 3 are updated, and the tests are changed on purpose.

## 12. On-device flow: the cry monitor (built, web only, 2026-10-24)

Status: **built, opt-in, web app only** (docs/design/35-cry-engine.md section 8). Policy version 3 of 2026-10-24
describes it; `dataFlows.ts` `ON_DEVICE_FLOWS` pins it (opt-in, off by default, Owner/Parent/Caregiver, raw signal
`{stored: false, sent: false}`, model from our own server, recipient `pushServices`, data row `cryMonitor`, web only)
and `dataFlows.test.ts` fails when either language stops saying it or still says the app never asks for the
microphone.

| Fact | Where in the code |
| --- | --- |
| The microphone is asked only when a person presses "Start monitoring" on `/hub/cry-monitor`, after a separate per-device consent (two checkboxes, versioned, stored as `{version, at}` in localStorage, cleared at sign-out, withdrawable on the page) | `cryMonitor/useCryMonitor.ts`, `cryMonitor/monitorStorage.ts`, `session/deviceState.ts` |
| Roles: Owner, Parent, Caregiver of the selected baby; never Viewer or Doctor; not in the native shell | `hub/hubEntries.ts`, `cryMonitor/CryMonitorPage.tsx` |
| Processing off (`echoCancellation`, `noiseSuppression`, `autoGainControl` false), mono, resampled to 16 kHz in an AudioWorklet; 0.975 s frames go to a worker and come back for reuse; only a score and a time reach the page; nothing is written to storage or the network | `cry/capture.ts`, `cry/captureWorklet.ts`, `cry/classifier.worker.ts`, `cry/engine.ts` |
| Model and WASM are same-origin (`/models/cry/`), runtime-cached by the service worker; no CDN, no third party at run time; CSP `script-src 'self' 'wasm-unsafe-eval'`, `Permissions-Policy: microphone=(self)` | `cry/modelAssets.ts`, `pwa/sw/cryAssets.ts`, `code/web/nginx.conf` |
| Saved: a running `fussy` event with `auto_detected: true` from the cry's start to its end, through the normal outbox (server author = the signed-in member); the parent's `cry_confirmed` answer | `cryMonitor/autoSpells.ts` |
| Leaving the page, `pagehide`, Stop, a stall or a lost microphone stop capture and the worker | `cryMonitor/useCryMonitor.ts`, `cry/engine.ts` |
| The alert to the family is the existing `cry_detected` Web Push (encrypted codes only, docs/design/09 section 2.12); the monitor device closes its own copy by tag | `cryMonitor/monitorNotifications.ts` |

Points for the owner and the lawyer (docs/PRIVACY-OWNER-CHECKLIST.md): the consent text and its legal basis (art. 11,
I and art. 14, §1, LGPD; a child's sound is processed even though never stored), the ECA Digital (Lei 15.211/2025)
read, the people in the room (the page and the policy ask the parent to tell them), and the retention of auto spells
(ordinary records, no separate period). Store labels: the audio is processed only on the device and never sent, which
Apple's App Privacy and Google's Data safety do not count as collected (docs/design/31 section 6); the native apps do
not offer the monitor today.

## 13. Consent and the terms of use (built 2026-10-27, docs/design/38-consent-and-terms.md)

- **What is recorded** (inventory row 23): user id, kind, version, time, language, declared capacity. No IP address. Kept
  until the account is deleted.
- **Gate**: the API group is behind one middleware (`ConsentGateMiddleware`); a route is gated unless it carries
  `AllowWithoutConsent(reason)` and is listed in `ConsentGateCoverageTests.Exempt`. Exempt: `/me/*` (profile, deletion,
  settings, consents), the version and health probes, reference data (catalog, vaccine schedule, age norms), the address
  proxy, the public push key and switching a device off, the Alexa and MCP endpoints (their command layer answers a person
  without consent), and the project board. Everything about a baby, the doctor's patients, export and import, invites,
  push settings, reminders and sync is gated.
- **Reminders**: `NotificationClaimer` skips a person without a current core consent (a reminder carries a baby's data).
- **Alexa and MCP**: `AssistantSubjects` answers `consent_required` before reading anything.
- **Withdrawal**: the core consent is withdrawn by exporting and deleting the account (Settings > Privacy and data
  explains it and leads there); an optional one by turning the feature off, which is recorded.
- **On the device**: the last accepted version, the notice seen and optional changes not yet sent (`consentStorage.ts`),
  cleared with the account's other device state.
- **Policy**: the privacy policy (version 9) has a "Your consent and the terms of use" section and a data row; the terms
  of use are public at `/terms` (version 1).

## 14. Caregiver rest estimate (2026-10-30, policy 10, docs/design/41-caregiver-rest.md)

- **What is stored** (inventory row 24): the person's own settings (`user_rest_settings`) and optional morning answers
  (`user_rest_mornings`). Not stored: the estimate, which is recomputed on each request from the baby's log.
- **Who sees it**: only the person. Not another member, the Owner, a Doctor, an assistant, the sync, the export or the
  backup file; the work windows and the estimate never appear in a log line.
- **Default and consent**: off for everyone; each person turns it on for herself. The policy lists it as an optional
  feature with its own legal-basis line, retention line and withdrawal path (turn it off, delete its data, or delete the
  account). The feature stays off for everyone until the owner settles the lawyer question on a separate consent.
- **Third parties**: none. **Consent version**: a `minor` entry (`2026-10-30.1`, policy 10): the feature is off, opt-in
  and adds no recipient, so the policy change is a notice, not a new acceptance for everyone; the owner may promote it
  to material after the lawyer answers (a later entry, never an edit).

## 15. "Report a problem" prefills the GitHub bug form (2026-11-03, policy 11)

- **What leaves the device**: when `VITE_ISSUES_URL` or `VITE_REPO_URL` points at a github.com new-issue page, the
  "Report a problem" link (landing footer, Hub > About) opens `.../issues/new?template=bug.yml` with four values in the
  query: the app version, the platform (`Web browser`, `iOS app`, `Android app`), the UI language and the route path with
  every segment that is not a plain route word (a UUID, a number, a token) replaced by `:id`, the segment after `invite`
  always replaced, no query or hash (`landing/outboundLinks.ts` `withIssueForm` and `issueScreen`,
  `landing/useProblemReportUrl.ts`). No account, baby, name, record or token.
- **Who receives it**: GitHub, only when the person taps the link: her browser loads the page, so GitHub sees the four
  values in the address (and, under its own terms, what any page visit carries). Lotties sends nothing itself. Nothing is
  posted until she submits the form; an issue is public. Other addresses (`VITE_ISSUES_URL` not on GitHub) are opened
  untouched; the `mailto:` fallback carries the subject and the app version in an email she sends herself (the
  `userLinks` row).
- **Policy**: the GitHub row of "Companies and services that receive data" said "Nothing from the app"; version 11
  names the four values and the trigger, in both languages. `legal/dataFlows.ts` keeps `github` as `userAction`, abroad.
- **Consent version**: a `minor` entry (`2026-11-03.1`, policy 11). Under the material rule of
  `Lotties.Domain.Consents.ConsentVersions` (new data collected, a new recipient or purpose, a change in rights or in who
  is responsible) this is none of those: GitHub was already a listed recipient for a person's own action, the four values
  are technical and not personal data, and the flow happens only on her tap. People who accepted an earlier version see
  the dismissible "policy updated" notice once; nobody is asked to accept again. The owner may promote it to material
  (a later entry, never an edit).

## 16. Privacy-first onboarding: optional names, birth as a week, doctors share per field (2026-11-06, policy 12)

Design: docs/design/46-privacy-first-onboarding.md. What changes in the data stored (inventory rows 2, baby profile and
health professional profile above are read with this section):

- **Baby**: `name` may be empty; a new `label` (preset `baby`/`girl`/`boy` or custom text) is the shown name when there
  is none. Existing names stay. `birthDate` of a baby saved from now on is the Monday of its week of birth
  (`birthWeekOnly = true`); older exact dates stay until edited or until the Owner/Parent chooses "store only the week"
  (one way: the exact day is not kept).
- **User**: `displayName` becomes optional; a new `roleLabel` (preset such as Mother or Friend, or custom text) is
  shown when there is no name. Cleared with the rest of the row on account deletion.
- **Doctor profile**: only the specialty is required; `displayName` and `registrationNumber` are optional and families
  see each only when the doctor turned on `shareDisplayName` / `shareRegistration`; otherwise only the specialty (and
  label). The account display name is never the fallback for a doctor profile.
- **Assistants**: unchanged. A label is never spoken as a name (`sayBabyName` needs a real name); doctors: specialty
  code only. No voice command changes (docs/VOICE-COMMANDS.md untouched).
- **Backup file**: carries `label`, `birthWeekOnly`; a missing name imports empty; authors stay stand-ins.
- **Policy**: version 12 describes optional names, labels, birth stored as a week and per-field doctor sharing, in
  both languages (rows "Your sign-in account", "Your baby's profile", "Health professional profile"). No new data
  category or recipient: `legal/dataFlows.ts` unchanged.
- **Consent version**: a `minor` entry (`2026-11-06.1`, policy 12). It collects less, adds no recipient or purpose and
  takes no right away; people who accepted an earlier version see the dismissible notice once. The owner may promote
  it to material (a later entry, never an edit).

## 13. Try-it demo accounts (docs/design/45-try-it-demo.md, 2026-11-06)

Decision: **no policy change.** A demo account is created by the visitor's tap, holds a random account id (issuer `urn:lotties:demo`),
a throwaway baby and synthetic events generated by the server, and is deleted automatically after `Demo:LifetimeDays` (default 3)
through the account-erasure path. It stores nothing about a person: no name, e-mail, device, locale beyond `en`/`pt-BR` on its consent
row, and no address (the remote address is only the in-memory key of the rate limiter, as on every anonymous route). No third
party is called (address lookup, push, assistants and export are blocked for demo accounts), so there is no new data category, no
new recipient and no new sensor. The policy text, `legal/dataFlows.ts` and the consent versions stay as they are; if a later change
makes the demo collect anything about the visitor (an e-mail for follow-up, analytics), it is a policy change first. The demo core
consent is recorded with capacity `demo` (never `guardian`); the visitor is told on the landing button that continuing accepts the
terms and the privacy policy and that no real data should be typed.

## 17. Bring your own database (2026-11-07, HELD: not in the shipped policy; docs/design/47-bring-your-own-database.md)

> **Held (owner decision, 2026-11-08).** The policy section, the data and recipient rows, `OWN_DATABASE_FLOW`, the
> `byo_database` consent text and the consent entry below were written in #63 but are **not shipped**: the shipped
> policy (**14** of 2026-11-12, consent version **`2026-11-12.1`**, section 18) does not carry them, and the feature stays off there (`Stores:Enabled=false`,
> allowlist). The privacy change ships later as **one material consent version** at the general release of the feature.
> The held texts are in `docs/legal-held/byo-database/` (a patch and a README with the release steps); nothing in the app
> imports them (`code/web/src/legal/heldLegal.test.ts`). `legal/forbiddenClaims.ts` stays shipped (a test helper, not a
> policy statement). This section describes the held text: read "policy 13" and "the policy says" below as "the held
> text says" (the numbers 13 and 14 went to the widgets' silent push: at release the held text takes the next one). The own-database screens (choice list, setup consent step, in-app guide; `locales/*/byoDatabase.json`)
> are shipped but reachable only where the feature is on; their consent-step facts are not part of the core consent
> digest.

Status: the sealed descriptor (T3), the endpoint guard (T4) and the store routing (T2) are on `main`; the management
endpoints and the `byo_database` consent kind (T6) are on a branch; the move in and out (T7), the reminder and assistant
handling (T11) and the account-deletion half in the user's database (T10) were built later on their own branches (design
47 section 12 has each status). Everything is behind
`Stores:Enabled` (off by default) and a per-account allowlist. The policy describes the feature as built to design 47's
MVP; the facts below are the ones the text is held to (`legal/dataFlows.ts` `OWN_DATABASE_FLOW`, `dataFlows.test.ts`).

- **What changes for the person**: nothing about the app or the account. Only where one baby's care records are stored
  changes: in a PostgreSQL database the baby's Owner picks (inventory row 25, section 3), read and written by the API.
  Opt-in, per baby, reversible; Lotties-hosted storage stays the default for everyone.
- **What stays with Lotties**: accounts, consents, memberships and roles, invites, doctor access, push, settings, the
  `babies` row (design 47 D3), and the sealed connection details.
- **Who can read**: the records pass through the API on every read and write (in memory only; the design forbids a
  persistent cache of health values in the Lotties database). The descriptor is AES-256-GCM sealed: a dump or backup of
  the control database alone does not reveal it, but **the API and the operator, who hold the key, can open it**. Not
  end-to-end encryption, not operator-blind (design 47 sections 3.3, 3.5, 11). The descriptor is never returned by an
  endpoint and is kept out of logs (`StoreCredentialsRedactionTests`).
- **The recipient**: a provider the person names and contracts herself (`THIRD_PARTIES` `ownDatabaseProvider`,
  `chosenBy: 'user'`), under its own terms, in the region she picked (art. 33 when abroad). It sees the API's address,
  never the phone's. It may pause, throttle or close a free database and may have no backups; Lotties keeps no copy
  after the move and its undo window (design 47 section 6, T7), and points to the export (design 24).
- **Account deletion (T10, on a branch, 2026-11-08)**: deleting the account always erases Lotties' side, the sealed
  descriptors included, so Lotties can no longer reach her database. The records in her database are deleted there only
  if she ticks "also delete these babies' records in my own database" in the delete dialog (opt-in, off by default, owner
  decision: it is her database and the delete cannot be undone); the box shows only when an erased baby has records there.
  If her database cannot be reached, the deletion still completes and the app lists the babies whose records stay there,
  with a hint to delete them herself; nothing about the database is logged or returned (design 47 section 9). For the time
  of the deletion the babies' writes and moves are blocked (`babies.account_deletion_started_at`, a timestamp only, gone
  with the baby row), so nothing new reaches her database between the wipe and the erasure. The policy
  text today ("The records in your own database are yours: delete them there when you want") stays true for the default
  and is not changed here: the owner ships the sentence about the opt-in with the next material policy version (no consent
  entry added now). Proposed wording: "When you delete your Lotties account you can choose to have Lotties delete these
  babies' records in your own database too; if you do not, or if your database cannot be reached at that moment, they stay
  there, under your control."
- **Anonymous aggregates and deletion (owner rule, 2026-11-08)**: account erasure keeps aggregate data derived from babies
  only when it is truly anonymous (no identifier of a baby, an account or a record, no name or free text, and it cannot be
  traced back, for example a minimum group size as section 11 promises); otherwise it is erased like personal data. No such
  table or job exists today (checked: `EfAccountDataEraser` touches none, no statistics table in the model). A future one
  needs a `KeepAnonymous` rule with its reason in `AccountErasureTests.Rules` (the test fails if that table references a
  baby or a user). This matches the policy's community insights text ("Statistics already calculated are group numbers with
  no link to any baby").
- **Not available for such a baby in the MVP**: reminders, invited members, doctor access (design 47 D9, D11). BYO
  babies are also left out of any aggregate (design 47 section 2.2), which today has nothing to leave out (community
  insights is not built).
- **Consent**: the optional consent `byo_database`, given by the Owner before a descriptor is saved. Its legal text was
  `code/web/src/legal/byoDatabaseConsent.ts` (en, pt-BR; legal-owned, part of the consent `textDigest`), now held with the
  policy; it names the provider and states the facts above. The setup wizard shows its own shorter facts from the i18n
  catalog (`byoDatabase.consent.fact1..7`), which are shipped and not part of the core digest; the release decides which
  text the wizard shows (held README step 5).
- **Who is responsible for what (owner request, 2026-11-08)**: the person is responsible for her database and her
  account at the provider (availability, backups and retention, costs, provider terms, security settings and access, the
  credentials and roles she creates, anything else in the same database, and any copy left there: an old copy after a
  move back, leftovers after disconnecting or replacing the details, the records left after deleting the account unless
  she asked for the wipe). Lotties is not responsible for loss, unavailability, deletion or exposure caused by her
  database, provider or settings, and stays responsible for its own processing: how it sends and stores the sealed
  details, its servers and the data in its own database; the held policy adds "nothing in this section limits the rights
  the law gives you". It is written as a split of duties, not a blanket disclaimer: a blanket "not responsible" would be
  a claim the code cannot back (the API reads and writes the records and holds the key) and weak under LGPD arts. 42-45
  and consumer law. Shipped wording: docs/BYO-DATABASE.md (box at the top, section 1), the choice screen list
  (`byoDatabase.limits.responsibility`), the setup consent step (`byoDatabase.consent.fact7`) and the in-app guide
  (`byoDatabase.help.sections.responsibility`); held wording: the policy section "Your provider and your responsibility"
  and the consent text. Not reviewed by a lawyer yet (brief item 19).
- **What the texts must never say**: `code/web/src/legal/forbiddenClaims.ts` (`findForbiddenClaims`) lists the claims
  ("end-to-end", "only you can read", "Lotties cannot see", "zero-knowledge", "never touches our servers", "we do not
  store your data", pt-BR equivalents) with the honest negation "this is not end-to-end encryption" allowed;
  `forbiddenClaims.test.ts` scans the policy, the terms and the consent text, and the own-database screens' tests can
  reuse it.
- **Policy (held)**: the held version 13 (written 2026-11-07) adds the section "Your own database", a data row, a recipient
  row and lines in legal bases, consent, rights, retention, security and transfers, in both languages. At release it takes
  the next policy number and the release date.
- **Consent version (held; superseded by the owner decision)**: #63 added a `minor` entry (`2026-11-07.1`, policy 13); it
  was removed before production and the release adds one **material** entry instead. The reasoning #63 gave for minor,
  kept for the lawyer: The material rule (`ConsentVersions`: new data
  collected, a new recipient or purpose, a change in rights or in who is responsible) is read here per person: for
  everyone who does not opt in, nothing is collected, sent or changed, so a new acceptance from everyone would ask them
  to agree to something that does not touch them. The one person whose data does go to the new recipient gives the
  separate `byo_database` consent, with the provider named, before anything is sent. Design 47 section 10 recommends
  minor; the lawyer is asked (brief item 19). The owner chose material (2026-11-08).

## 18. Widget silent push (policy 13 of 2026-11-11 for the Android app, policy 14 of 2026-11-12 for the iOS app, docs/design/37b-widget-silent-push.md)

Shipped for the Android app in policy 13 (2026-11-11), consent version `2026-11-11.1` (minor, owner decision
2026-11-11): the data row `widgetUpdates`, the recipient row `appPushServices` (Google Firebase Cloud Messaging), a
legal-basis line, how it stops (rights), retention and a transfers line, in both languages (`legal/dataFlows.ts`,
`dataFlows.test.ts`). The iOS app joined in policy 14 (2026-11-12), consent version `2026-11-12.1` (minor, owner
decision 2026-11-12, legal basis unchanged): the same rows now name the iOS and Android apps, Apple Push Notification
service next to Google Firebase Cloud Messaging, the APNs environment ("whether it is a development build", Apple only)
in the data row, the iOS lock screen next to the home screen (the widget extension ships lock screen families), and
Apple in the retention and transfers lines. Why it could not wait for an iOS release: the production Secret already
holds the APNs values, so once the flag is on `GET /push/silent/status?channel=apns` answers enabled, and the policy
had to name Apple before any iOS build that registers a token can reach people. The feature is built and off
(`SilentPush:Enabled=false`); the flag goes on in production only after policy 14 is live at `/privacy`.

- What starts it: the person adds a Lotties widget in the Android app; once `GET /push/silent/status?channel=fcm` says
  silent pushes are on, the app asks Firebase for the token and registers it with our API (`POST /push/devices`, current
  core consent required, refused for demo accounts). Removing the last widget (checked at every launch and resume) or
  signing out unregisters it. The token is made by the Firebase library in the app (second Google row of section 3);
  with FCM auto-init off it makes no token, so no registration with Google, before that moment.
- In the iOS app the same gate runs with `channel=apns`: with a Lotties widget on the home or lock screen
  (`WidgetCenter` configurations) and the status on, the app asks iOS for the APNs token (`registerForRemoteNotifications`,
  no permission prompt; no Firebase or other push library on iOS) and registers it with its environment (`production`
  in a Release build, `sandbox` in an Xcode debug run). Unregistering is the same as on Android.
- What is sent and to whom: section 3 above. Content-free by construction (one constant payload, tested); the server
  never puts a baby id, a name or an entry in it.
- Who gets a push: the baby's members except a Doctor (her patients never enter the parents' shell), with a current core
  consent; never for a baby on the family's own database (as reminders); the device that made every change of the batch
  is skipped.
- Logs (row 17, no change of kind): silent push lines carry user ids, device ids, baby ids, counts and outcomes only;
  the senders' HTTP clients have no request logging (`RemoveAllLoggers`: an APNs token is in the request URL), and no
  push service response body is logged (only the short APNs `reason` code).
- Device storage (section 4): `lotties.silentPushDevice`, the server id of the registration, never the token.
- Widget files on the device (the snapshot in the app's own storage for the widgets, design 37 section 6): no change,
  covered by "the app's own storage" (owner decision 2026-11-11).
- Legal basis: contract (art. 7, V), owner decision 2026-11-11, kept for the iOS app on 2026-11-12. The lawyer was
  asked to confirm two points (the timing hint does not make the token health-related data; art. 7, V covers the
  transfer to Apple and Google); no answer yet, so this is not a lawyer-reviewed basis.
- Gaps and open points: the cold path (a terminated app cannot refresh its widget from a push; any fix that lets native
  code fetch data is a new flow to audit, design 37b section 12 question 1; owner decision 2026-11-11: warm only for
  now). The quiet Firebase start and the gate are covered by unit tests only, not yet observed on a device (design 37b
  section 14). A token made while the flag was on stays with Apple or Google after a switch-off (the app does not delete
  it).
- iOS (policy 14): nothing observed on a device or against Apple. The iOS receive code and its configuration
  (`aps-environment` entitlement, `remote-notification` background mode) were written without Xcode and never run; the
  APNs sender is tested against a fake handler only. A build that registers a token also needs the Apple provisioning
  of design 37b section 10 (Push Notifications on the App ID, the regenerated `Lotties App Store` profile with
  `aps-environment`, the `IOS_PROFILE_BASE64` secret).

## 19. Community insights aggregation and serving (2026-11-18, docs/design/34-community-insights.md, docs/design/34a-community-insights-ripd.md, docs/agents/RIPD-COMMUNITY-INSIGHTS-UPDATE.md)

**Status: partly built, off by default.** The consent record (`community_consents`, T2), the statistics catalog
(`code/api/data/community-statistics.json`, T4), the aggregation job (`CommunityAggregationJob`) and the serving
endpoint (`GET /api/v1/babies/{babyId}/community-statistics`, since 2026-11-27; it replaced
`GET /api/v1/community/statistics/{statisticKey}`) are built behind
`CommunityInsights:Enabled` (default `false`). Nothing is collected, aggregated or served while the flag is off. The
privacy policy describes the feature as "not active yet" (`PLANNED_FLOWS` status `planned` in `legal/dataFlows.ts`).
This section documents the data flows for when the feature is activated. **ON_DEVICE_FLOWS is NOT affected**: community
statistics are computed entirely on the server; no device sensor is involved.

**Event loading (2026-11-27): code exists, switch off, no data read yet.** The code that reads opted-in babies' events for the
job is built (docs/design/34-community-insights.md section 5.3) behind its own switch `CommunityAggregation:ReadEvents`, default
`false`, which no settings file, chart or deploy value in the repository sets. In production `CommunityInsights:Enabled` and
`CommunityAggregation:Enabled` are already on, so the job runs, but with the switch off it reads no event or other data-plane
table (a test fails on any such query) and only writes the placeholder release with no cells: **no baby's data has been read for
community statistics**. The switch is to be turned on only in the same deploy as the policy rewrite (task T9). With it on, the job
reads, per opted-in baby on the built-in store only, the start and end of her feeding, sleep, tummy time and fussy events from the
first full day after her consent in force, the payload members listed in design 34 section 5.3 (bottle kind and drunk amount, sleep
kind and pauses, tummy time pauses, what helped a crying spell and the false-alarm flag), her stored birth date (for the age in weeks,
then dropped) and the family grouping; never notes, names, other members, time zones or other event kinds. A kind of sleep a family does not log is treated as missing, never as zero, and a baby who never logs tummy
time is not counted for it, so a statistic is computed only over the babies whose records actually hold its value (design 34
section 5.3). The cap key is a new
operator secret (`COMMUNITY_CAP_KEY`), not personal data. Not built yet, although 19.1 describes them: the read-only role
`lotties_insights_ro` (the job uses the API's connection) and the run log table `community_runs`. The differences between what is
read and the consent text and policy wording are listed in design 34 section 5.3 for the T9 rewrite; this change does not edit the
published texts, `legal/dataFlows.ts` or the policy version.

### 19.1 Aggregation (what goes in, what comes out)

- **Inputs:** opted-in babies' live events read through the normal repositories by a weekly background job
  (`CommunityAggregationJob`, Sunday 03:30 server time). Per-baby summaries are computed in memory; no staging table
  of per-baby values exists. Inputs are limited to age in completed weeks, amounts, durations, counts and measurements
  per local day; never names, birth date (computed to weeks and dropped), timestamps finer than local day / part of day,
  notes, custom field text, medications, prescriptions, vaccines, symptoms, temperatures, appointments, care providers,
  members, doctor data, push or assistant data, or the account. Demo accounts and babies stored in the family's own
  database are excluded.
- **Safeguards applied in memory:** per-baby contribution cap (`capPerBaby`, deterministic keyed sampling), clipping to
  published ranges, per-baby summaries before percentiles, k-suppression (k = 20 distinct babies from 20 distinct
  families), dominance suppression (one family > 25% of values suppresses the cell), complementary suppression,
  hysteresis (publish at 20, suppress at 18 once published), fixed band edges from the catalog, differential privacy
  in two tiers (strict epsilon 0.2 for crying shares; relaxed epsilon ~5 for tummy-time share of days and, when
  promoted, percentile outputs; see docs/design/34-community-insights-tier-b.md).
- **Outputs:** a release row (`community_statistics_releases`) containing the aggregated cells as JSON, plus one run
  log row (`community_runs`, no baby ids). Only the current and previous release are kept; the previous is deleted on
  the following run.
- **Who can access the inputs during aggregation:** nobody. The job reads with a read-only database role on the event,
  baby, membership and consent tables; write access is limited to `community_runs` and the release table. No human runs
  ad-hoc pooled queries.
- **Legal basis:** explicit consent (LGPD art. 11, I and art. 14, §1); legitimate interest is NOT the basis for the
  inputs (sensitive data).
- **Retention:** inputs exist in memory only during the run; releases: current + previous only; run log: 2 years;
  consent records: while the baby exists, then as long as needed to prove consent (needs lawyer, O8; proposal 5 years,
  baby id hashed after erasure).

### 19.2 Serving (what is served, caching, rate limiting)

- **Endpoint (2026-11-27):** `GET /api/v1/babies/{babyId}/community-statistics`, one answer per baby with every v1
  statistic for that baby's age in completed weeks today (UTC); it replaced `GET /api/v1/community/statistics/{statisticKey}`,
  which took the caller's first opted-in baby. Design 34 section 6 "Serving" has the answer shape.
- **What is served:** the release's generation time, the days the percentile statistics read (the previous calendar
  quarter), and per v1 statistic its period (`previous_quarter` or `since_consent`) and either no cell or the cell of
  her age: the band served (fine or coarse fallback), the group size bucket as published (`20-49`, `50-99`, `100+`, never a
  count) and the named values. No epsilon, no k, no suppression reason, no confidence label. Crying is served only from a
  `100+` cell (`CommunityServingThresholds`); a withheld cell looks exactly like an absent one. Nothing identifies any baby
  or family; no free text, no names, no timestamps finer than the release time. What the request reveals to the server is
  only which baby the family asks about, which it already knows. The baby's birth date is read (control plane) only to
  compute her age band for the answer.
- **Access controls:** authentication required; family members of that baby only (`BabyReadFamily`: Owner, Parent,
  Caregiver, Viewer; a Doctor never, whatever her scopes); that baby's community insights consent in force under the current
  text, else 403 `community_consent_required` (one code for none, withdrawn and older text); demo accounts excluded
  (`DemoBlockedRoutes`); behind the core consent gate; feature flag `CommunityInsights:Enabled` gates the endpoint (bare 404
  when off). Note: because Caregivers and Viewers may call it, a 200 or a 403 tells them whether the consent is on, a state
  design 34 section 3.1 otherwise shows only to Owners and Parents.
- **Caching:** `Cache-Control: private, max-age=300` (five minutes), `Vary: Authorization`; strong ETag, a hash of the baby
  id, the release row and the exact body (two babies never share one); 304 Not Modified on `If-None-Match`. No shared cache:
  the web service worker never caches `/api/` and nginx adds no `Cache-Control` to `/api/`.
- **Rate limiting:** per user per hour over all her babies (`RequestLimitPolicies.CommunityStatisticsRead`, 60).
- **Third parties:** none. Computed and served on the home lab servers; no processor, no recipient. In transit, the
  response passes through Cloudflare's proxy like all traffic (audit section 1, C2).
- **International transfer:** none beyond the Cloudflare proxy already disclosed.
- **Web client:** Dexie table `communityStatistics` (one row, like `ageNorms`), `useCommunityStatistics()` hook; each
  caller uses a pooled cell when it exists and passes its gate, else `priorFor` of the age norms, else its built-in
  default. Offline: the last downloaded copy.

## 20. Prediction accuracy outcomes and community prediction aggregates (2026-11-25, policy 16)

Added by the prediction commits of 2026-11-18/19 (`PredictionOutcomeResolutionService`, `PredictionService`,
`CommunityPredictionAggregator`, `Lotties.PredictionBackfill`) without a policy change; policy 16 describes them.
`PredictionOptions:AccuracyTrackingEnabled` (default `false`) is `true` in `deploy/homelab/values/api.yaml`, so production
writes outcomes today. Facts from the code (`legal/dataFlows.ts` `DERIVED_FLOWS`, held by `dataFlows.test.ts`):

- **What is written** (inventory row 26): on every `GET /babies/{id}/predictions` by a member who may read the daily log
  (Owner, Parent, Caregiver, Viewer, a Doctor with the daily log scope), one pending row per prediction of the answer
  (any event type with enough history: sleep, feeds, diapers, medication doses, custom types), once per baby, type and
  anchor (a later answer for the same history adds nothing). The work runs after the
  response in its own DI scope (`PredictionOutcomeRecorder`, which enters the baby's store); at most
  `MaxPendingOutcomes` (50) pending rows per baby and type are kept: older ones are expired (closed with no actual time
  and no error, never counted in an average). Creating or editing an event of that type resolves every row anchored
  before it that is pending or holds a later event (`EventService`, own scope; the first event after the anchor by event
  time wins, whatever the order of arrival); an
  edited start time first deletes resolved rows anchored at the old time. `POST /predictions/feedback` (Owner, Parent,
  Caregiver; `predictionId` = type key and the expected start as ISO 8601 UTC, older tick ids still accepted) can resolve a
  row from a "was it right" answer (error 0 or a 24 h sentinel), but the web never reaches it (section 20.2).
  `PredictionOptions:OutcomeRetentionDays` (code default 0 = kept with the baby, for self-hosted copies) is `180` in
  `deploy/homelab/values/api.yaml` since policy 17: each time a new row is recorded for a baby (after the anchor check, so
  a predictions answer for the same history deletes nothing), every row of that baby, of every type and in every state
  (pending included, so a row that never resolves does not stay), anchored more than 180 days before now is deleted
  (`DeleteAnchoredBeforeAsync`; `predicted_at` equals `anchor_at` for live rows). There is no job (a cross-store job is
  not built): a baby with no new row, because nobody opens her estimates, no new entry gets an estimate, or tracking is
  switched off, keeps her rows until she is erased. The policy says exactly that. The backfill
  tool (`code/api/tools/Lotties.PredictionBackfill`, run by the operator against the Lotties database) can write
  resolved rows for past events.
- **What is read**: only `GetMaeAsync`, per baby and type, when `PredictionOptions:BlendingEnabled` is on (default
  `false`, not set in production): today nothing in the API reads the rows back. No route returns them; they are not in
  the backup file (`BackupFile`), the device export or the sync.
- **Who sees**: nobody in the app; the operator through the database and its `pg_dump` copies.
- **Plane** (docs/design/47-bring-your-own-database.md section 2.1): a data table since 2026-11-25 (13th entry of
  `DataPlane.EntityTypes` and `DataPlaneTables`, data chain migration `AddPredictionOutcomes`): for a baby on the family's
  own database the rows are written there and moved, copied and wiped with her other records; the Lotties database never
  holds them for such a baby.
- **Erasure**: `AccountErasureTests.Rules` `prediction_outcomes.baby_id` = Erase (`EfAccountDataEraser`, built-in), and
  the own database wipe (`AccountErasureOwnStoreTests.OwnStoreTables`).
- **Third parties**: none. **Legal basis**: contract (art. 7, V) for estimates from daily records; the health consent
  (art. 11, I) for an estimate about a health entry. **Retention**: 180 days from the anchor, applied on the next row
  recorded for the baby; otherwise with the baby (policy 17).
- **Policy 16** (2026-11-25): a data row `predictionAccuracy` (what is saved, not shown, not exported, not combined across
  families, the unused answer field), a legal-basis line and a retention line, in both languages.
- **Consent version**: a `minor` entry (`2026-11-25.1`, policy 16). Reasoning: under the material rule of
  `Lotties.Domain.Consents.ConsentVersions` (new data collected, a new recipient or purpose, a change in rights or in who
  is responsible) nothing new is collected from the person (the rows are derived from records she already keeps), there
  is no recipient, and the purpose is the one the policy already states for records ("calculate summaries and estimates
  for you"), written as keeping the estimates accurate. A stricter reading (a new kind of stored derived health data, on
  for everyone) would make it material; the owner may promote it (a later entry, never an edit). Native builds were just
  released with consent `2026-11-15.1`, and a material entry would ask every person to accept again.
- **Policy 17** (2026-11-26): the retention line of both languages says that each record is deleted once the time its
  estimate counted from is more than 180 days in the past, only the next time a new accuracy record is saved for that
  baby, and that with no new record they stay until the baby is erased. `dataFlows.ts` holds `deletedOnNextRecord` and
  180 days, and `dataFlows.test.ts` checks that `api.yaml` sets the same value. **Consent version**: a `minor` entry
  (`2026-11-26.1`): nothing new is collected, no recipient or purpose is added and no right changes; the data is kept for
  less time than policy 16 said.

### 20.1 `community_prediction_aggregates`

- **Not filled today.** `CommunityPredictionAggregator` (`ICommunityPredictionAggregator`) and
  `EfCommunityPredictionAggregateRepository` (`ICommunityPredictionAggregateRepository`) are not registered in DI and not
  called by any job or route; the table created by `AddCommunityPredictionAggregates` stays empty. The policy says the
  accuracy records "are not combined with other families' records", which is true only while this stays so. The table is
  global (no baby id) and stays in the Lotties database.
- **What the aggregator would do if wired** (fixed 2026-11-26, still unwired; tests
  `CommunityPredictionAggregatorTests`):
  1. Population: the consent snapshot of `CommunityAggregationJob` (`CommunityPopulation.SnapshotAsync`, shared by both:
     latest `community_consents` line a yes under the current text, and a real Owner, so no demo or deleted account),
     taken at run start; a withdrawal takes effect on the next run. A baby with any demo member
     (`users.issuer = 'urn:lotties:demo'`) is also left out.
  2. A cell (age band, type, phase, engine version) is stored only with at least 20 distinct babies from 20 distinct
     families (`CommunityStatisticsValidator.MinimumK`; a family is the babies sharing an Owner, so twins count once)
     and when no family gave more than 25 % of its outcomes (`CommunityStatisticsAggregator.IsDominatedByOneFamily`,
     the rule of section 19). Each run replaces the whole table in one save: a cell that no longer qualifies and the
     rows of earlier runs are removed. There is no per-baby cap and no noise: the values of the cell are outcomes, so a
     family may give up to 25 % of them, and median, p10, p90 and sums are exact.
  3. No baby or family id is stored and the cell has no time finer than an ISO week (now a real ISO week label such as
     `2026-W48`).
  4. Labels: written and read through `CommunityPredictionAggregateLabels` (`AgeBands.Label`, `DayPhases.Label`), so
     the reader finds what the aggregator writes. The reader (not registered either) is unchanged while the table is
     empty.
  5. BYO babies are left out: only babies on the built-in store with no move between stores in progress or in its undo
     window are read, from the Lotties database; another store is never read (design 47 section 2.2). The rule is part of
     the shared snapshot `CommunityPopulation.SnapshotAsync` (`EfCommunityConsentRepository.FilterEligibleBabiesAsync`), so
     `CommunityAggregationJob` applies the same one.
- **Before it may be turned on**: register it and a weekly caller behind a flag, describe it in the policy's community
  section and the community consent text (a policy change of its own), and decide whether to add a per-baby cap and
  noise like section 19.

### 20.2 Other findings (not fixed here)

- Fixed: the web's `PredictionFeedbackButton` sent `predictionId` as `typeKey:<ISO time>` while the server parsed only
  `typeKey:<ticks>`. The web now sends `predictionFeedbackId` (the expected start as ISO 8601 UTC) and the server accepts
  both forms. Still true: the button is in `PredictionCard`, which only `PredictionsSection` uses, and that component is
  mounted nowhere outside its test, so the app does not ask for an answer, as the policy says. If it is wired, the
  server stores the answer as an error of 0 or 24 hours, and those values would count in `GetMaeAsync`.
- Fixed: the feedback route needed only the daily log read policy (a Viewer or a Doctor could write into the accuracy
  records); it now needs `BabyLog` (Owner, Parent, Caregiver).
- Fixed: pending rows over the limit were closed with error 0 and counted as accurate results in `GetMaeAsync` and the
  aggregator. They are now expired (no error), which both leave out. Rows closed that way before the fix (actual time
  equal to the expected one, error 0) are still stored and still counted.
- Fixed in part: rows grew with every predictions request. They are now recorded once per baby, type and anchor (two
  concurrent requests can still both record one, as there is no unique index), and `OutcomeRetentionDays` is 180 in
  production (policy 17; pending rows and every type included). Still true: deletion happens only when a new row is
  recorded for the baby, so a baby whose estimates nobody opens keeps her rows until she is erased (the policy says so).
- Fixed: the resolution after an event write resolved the oldest pending row with whichever event arrived. It now gives
  each row the first event after its anchor by event time, with a conditional write, so out-of-order or concurrent
  writes end the same way.

## 21. Optional phone microphone: the experimental hands-free voice test (2026-11-28, policy 18)

> Superseded in part by section 22 (policy 19): hands-free now logs the entries it understands. The rows below that
> say the page writes no event, reads no baby data and that nothing becomes an entry describe policy 18 only.

Status: **an experimental feature of the published iOS and Android apps, off by default** (owner decision of 2026-11-28,
which replaced "the voice lab branch is never merged"): the voice test of the hands-free mode (docs/design/49a-voice-lab.md;
design 49 on `docs/hands-free-design`). It is compiled only into the phone builds (`VITE_VOICE_LAB=true` in
`code/web/.env.native`; the web builds do not set it, so the web bundle has no voice test chunk and no `/lab/voice` route),
offered only inside the app (`isNativeApp()`), and runs only after the person turns it on in Settings > Experimental >
Hands-free (voice test), after an explainer. The phone builds therefore carry `RECORD_AUDIO` and the iOS microphone and
speech recognition purpose strings (section 3), now localised (`en.lproj` and `pt-BR.lproj` `InfoPlist.strings`).

Policy 18 says, in both languages: only in the iOS and Android apps, not in the web app; an experimental feature, off until
the person turns it on in Settings > Experimental > Hands-free (voice test), used only to test how well the app understands
spoken commands; turning it on asks for no permission, the permissions are asked only at a tap to speak; the microphone
listens only after a tap, until the phrase ends or she cancels, and leaving the screen or the app stops it; speech is
turned into text by the phone's own recogniser in on-device mode, never a server instead; on Android a button in the
technical details can ask the phone's speech service to download a missing language (the service fetches it from its own
provider; Lotties sends it no audio or text); the audio is never recorded, stored or sent by Lotties; the recognised text
stays in memory on that screen until she leaves it, what she says in Try it is never saved or exported; nothing becomes an
entry and no baby data is read or changed; the guided test's results leave the phone only in a file she exports herself,
and the file's contents are listed (below); not using it changes nothing; it can be turned off in Settings or by removing
the permission, and signing out turns it off. Device storage lists the switch; retention says what is kept.
`dataFlows.ts` `ON_DEVICE_FLOWS` pins it (`handsFree`: `experimental`, permissions microphone and speech recognition,
opt-in, off by default, `consentBy: 'self'`, raw signal `{stored: false, sent: false}`, `derivedText:
'memoryUntilExported'`, `modelFrom: 'phoneSystem'`, no recipient, Android and iOS, data row `handsFree`) and
`dataFlows.test.ts` holds the text to it, including the Settings path and the "Try it" label as the catalogs spell them,
and that no sentence still says "only in test versions".

Facts, checked against `feat/voice-lab` on 2026-11-28:

| Fact | Where in the code |
| --- | --- |
| Built only into the phone builds: `VITE_VOICE_LAB` read through the inline comparison, so a build without it drops the route and the Settings group; the app entry's static graph never reaches `voiceLab/`, `voice/` or `platform/speech*` | `AppRoutes.tsx`, `pages/SettingsPage.tsx`, `voiceLab/voiceLabSwitch.test.tsx` |
| Offered only inside the app; off by default; the switch first shows the explainer (experimental, records nothing, changes no baby data, microphone only after a tap, recognised on the phone, can be turned off); turning it on calls no plugin and asks for no permission | `voiceLab/featureFlag.ts` `voiceTestOffered`, `voiceLab/VoiceTestSetting.tsx`, `voiceLab/voiceLabRoute.test.tsx` |
| Off (or outside the app): `/lab/voice` goes back to Settings and nothing starts; turning it off or signing out while the page is open unmounts it, which cancels a listen and drops every result | `voiceLab/VoiceLabRoute.tsx`, `voiceLab/useListen.ts` |
| The switch is the only thing kept: `localStorage` `lotties.voice-test.opt-in`, part of the account's device state (cleared at sign-out and when another account signs in on the device) | `settings/voiceTestOptIn.ts`, `session/deviceState.ts` |
| The permissions are asked at the first Speak, not at install, start or the switch: Android `RECORD_AUDIO` (Capacitor alias `microphone`); iOS speech recognition, then microphone | `speech/LottiesSpeechPlugin.kt`, `ios/App/App/LottiesSpeechPlugin.swift` |
| On-device only: Android `SpeechRecognizer.createOnDeviceSpeechRecognizer` (Android 12+, language checked installed on 13+); iOS `requiresOnDeviceRecognition = true`, refused when `supportsOnDeviceRecognition` is false. Where the phone cannot, the page says so (`on_device_unavailable`, `language_unavailable`, and a warning when the phone reports no on-device recognition) and never retries on a server | same plugins; `platform/speech.ts`, `voiceLab/onDeviceOnly.test.ts` |
| Listening is one phrase per tap (`listenOnce`), shown by a bordered microphone state ("Listening. Speak now.", announced) with Cancel, ended by the recogniser's end of speech (iOS: 1.2 s without a new partial result), Cancel, a watchdog timeout, the app going to the background, an audio interruption, `visibilitychange` (hidden), `pagehide` or leaving the page | plugins, `voiceLab/useListen.ts`, `voiceLab/ListenControls.tsx` |
| Audio buffers go from the microphone to the recogniser in memory; no file is written, no network call is made by Lotties' code, nothing is logged (no `console`, no `appLog`, nothing in the native plugins) | plugins; `voiceLab/VoiceLabPage.test.tsx` |
| The page writes no event and nothing to Dexie, the outbox, `localStorage` or the server, reads no baby data and calls no API; the recognised text is React state of the page (Try it: the last 5 tries), gone when the person leaves it | `voiceLab/useVoiceLab.ts`, `voiceLab/VoiceLabPage.tsx` |
| Export (guided test only): on the person's tap, `lotties-voice-lab-*.json` through the share sheet (`platform/saveFile.ts`): the fixed test phrases with their expected command, condition and retries, for each the first and latest attempt (alternatives, confidences, parsed result, pass, wrong action or amount, latency, error, on-device flag, time), the summary, the export time, the app version and commit, the platform and OS version, and per language what the phone reported (recogniser and on-device availability, language install state, phrase hints, permission states). No account, member or baby field; Try it is never exported (tested) | `voiceLab/ExportResults.tsx`, `voiceLab/labModel.ts` |
| Android language download: only on the button in Technical details; `triggerModelDownload` on the on-device recogniser with the language tag; the system speech service downloads its model from its own vendor | `speech/LottiesSpeechPlugin.kt` |

Version: **still minor, policy 18, consent entry `2026-11-28.1`** (not published yet, so its text was edited in place and
its `textDigest` updated, no new entry). Design 38 section 2, decision 3, and section 11: no new data reaches Lotties, no
new recipient, no change of rights, purpose of the service or controller; the feature is opt-in, off by default, behind its
own switch and the phone's permission, and processes nothing on our side. Existing consents stay valid (the newest material
entry is still `2026-11-15.1`) and builds with section 11 accept their bundled version.

Open points (not decided here):

- On Android the on-device recogniser is a system service on the phone (another app, often Google's speech services):
  whether handing it the microphone counts as "sharing with another app on the device" for Play's Data safety is an owner
  question (design 49 section 3.4). The policy does not describe what the OS vendor does inside that service beyond the
  on-device API.
- Store forms: App Store Connect privacy labels and Play Data safety must be checked for the published apps now that the
  microphone permission ships (design 20 section on the microphone; docs/PRIVACY-OWNER-CHECKLIST.md).
- No legal basis bullet was added for it (the processing happens on the phone and nothing reaches Lotties); the owner may
  want one in the next material rewrite.
- The web cry monitor is switched off (`VITE_CRY_MONITOR`, PR #120); the policy's cry monitor passages (rights link to
  `/hub/cry-monitor`, the data row) were not rewritten here.

## 22. Hands-free logs entries (2026-11-28, policy 19)

Status: **experimental, phone apps only, off by default** (owner decision of 2026-11-28: "hands-free now really logs, in
the same way as the voice assistants do"; docs/design/49b-hands-free-logging.md). Same build switch, same on-device
recogniser and the same opt-in place as section 21; what changed is what happens after the text is parsed.

What is new for privacy:

- **New stored data: none of a new kind.** A command the app understands becomes an ordinary event of the baby (bottle,
  breastfeed, sleep, wake-up marker, diaper), written through the same local store and outbox as a tap and synced to our
  server with the next sync, so it reaches the people who see that baby and the backups like any entry. The event payload
  carries the origin marker `via: "handsfree"` (or `updated_via: "handsfree"` on a running feed or sleep it stopped that
  another origin started): the word only, never what was said. Undo is the normal soft delete of hands-free's own last
  entry (rules in design 49b section 4).
- **Not stored:** the audio (never, as before), the recognised text and the n-best list (page memory only, dropped when the
  page closes; never logged, exported or sent).
- **Kept on the device:** the undo slot (`localStorage` `lotties.hands-free.last-write`: which entry hands-free made last,
  for which account and baby, when, and its edit stamp, or that the last thing was a stop; ids and times only), until
  hands-free writes again, she switches it off, signs out or another account signs in, so undo still works after the
  phone closed the app; the policy's device-storage line says so.
- **No new recipient, no new third party, no new server call:** the writes are the existing `PUT`/`DELETE
  /babies/{id}/events/{eventId}` of the sync. The server now sanitizes the origin members a client sends (`AppOrigin`):
  any value but `handsfree` where hands-free may write it becomes the stored value or is dropped (never a refusal, so no
  real change is dead-lettered), so the app cannot claim Alexa, Siri, Android or an AI assistant nor create a deletion
  request; a backup restore still carries the origins its file holds.
- **The opt-in does not carry over:** the stored value changed (`lotties.voice-test.opt-in` = `logs`); a person who turned
  on the policy-18 test (`on`) reads as off, sees "Hands-free changed: it now logs entries" and the new explainer.

Policy 19 says, in both languages (data row `handsFree`, summary, retention, device storage, security): the purpose now
includes logging entries by speaking and two questions; that an understood command is logged at once as an ordinary entry
for the baby on the screen, saved on the phone and sent with the next sync to the people who see the baby; the mark and its
only content (the word "handsfree"), and "finished by hands-free" on a stopped timer; that apart from that stop it never
changes or deletes what someone else logged, and "undo" removes only its own last entry on that phone within 60 minutes if
nobody changed it; that it never logs a medicine; that the guided test logs nothing; that the earlier opt-in is asked
again. `dataFlows.ts` gains `savedEntries` (`spokenCommands` for hands-free, `cryingSpells` for the cry monitor) and
`dataFlows.test.ts` pins every sentence above.

Facts, checked against `feat/handsfree-log` on 2026-11-28:

| Fact | Where in the code |
| --- | --- |
| One writer: the runner applies the pure command layer's plan with `createEvent`, `editEvent` (the stop) and `deleteEvent` only, in one Dexie transaction; no other hands-free, voice-test or parser source writes | `handsFree/handsFreeRunner.ts`, `handsFree/handsFreeRules.ts`, `handsFree/onlyWriter.test.ts` |
| Every created entry carries `via: handsfree`; a stop of another origin's entry adds `updated_via: handsfree` | `handsFree/handsFreeRules.ts` (`marked`, `markedChanged`), tests |
| The text is not kept: the alternatives go from the listen result to the parser inside the runner and are dropped; the page keeps the last five results (heard text and outcome) in React state only; nothing is logged | `voiceLab/useHandsFree.ts`, `voiceLab/VoiceLabPage.test.tsx` (console and app log spied) |
| The guided test never writes (tested on a real local store) | `voiceLab/VoiceLabPage.test.tsx` |
| The undo slot holds ids and times only, is validated on read, and is cleared at sign-out, on an account switch and when hands-free is switched off | `handsFree/lastWrite.ts`, `settings/handsFreeLastWrite.ts`, `session/deviceState.ts`, `handsFree/lastWrite.test.ts` |
| The server stores no client origin but `handsfree` (others reset to the stored value or dropped, never refused) | `Lotties.Domain/Assistants/AppOrigin.cs`, `EventService.UpsertFromAppAsync`, `AppOriginTests` |
| Viewer and Doctor write nothing; a Caregiver keeps the app's lock on someone else's timer | `handsFree/handsFreeRules.ts`, tests |

Version: **minor, policy 19, consent entry `2026-11-28.2`** (design 38 section 2, decision 3, and section 11). Reasoning:
no new kind of data reaches Lotties (the entries are the same events a tap writes, and the marker is the same kind of
undeclared payload member the assistants and the cry monitor already write), no new recipient, no change of rights,
purpose of the service or controller; the feature stays opt-in, off by default, and asks again before it logs. Existing
consents stay valid (the newest material entry is still `2026-11-15.1`). This is the recommended default, not a legal
review: no lawyer has approved it. Not published yet: the device-storage line (the undo slot kept on the device) was edited in
place and the entry's `textDigest` updated, no new entry.

Open points (not decided here):

- Whether the owner wants the hands-free mark shown in exports or the doctor's view differently from the assistants' (today
  it is a payload member like `via: alexa`, shown as "Added by Hands-free" in the day list and sheets).
- A backup restore can carry any origin its file holds (the file is Lotties' own export); a hand-edited file could
  claim an assistant's name. Not changed here.
- The store forms of section 21 stay open; App Review notes should now say the feature logs entries.


## 23. Hands-free pauses and resumes running timers (2026-11-28, policy 20)

Status: **experimental, phone apps only, off by default**, as sections 21 and 22. Owner decision of 2026-11-28:
hands-free gets "pause" and "resume", and both work on running timers made by anyone, not only on entries hands-free
created (docs/design/49b-hands-free-logging.md section 4a).

What changed for privacy:

- **A sentence of policy 19 became false.** It said that, apart from stopping a running feed or sleep, hands-free never
  changes or deletes what someone else logged. Now it may also pause or resume a running breastfeed, bottle, sleep or
  night waking that another person started. Policy 20 says, in both languages (data row `handsFree`, purpose cell): it can
  stop a running breastfeed or sleep (with its night wakings), and pause or resume a running breastfeed, bottle, sleep or
  night waking, including one another person started, without changing anything else someone logged; such an entry is
  marked as changed by hands-free; it never deletes what someone else logged; the purpose names stopping, pausing and
  resuming; an earlier hands-free opt-in is asked again; the device-storage line says the undo slot may hold that the
  last action was a stop, a pause or a resume. `dataFlows.ts` (`savedEntries: 'spokenCommands'` doc) and
  `dataFlows.test.ts` pin each sentence and that the old claim ("Apart from that stop", "finished by hands-free") is gone.
- **New stored data: none of a new kind.** A pause or resume writes the same payload members a tap on Pause or Resume
  writes (`paused_at`, `paused_seconds`, `pause_count`, a bottle's `segments`, a breastfeed's `side_since`; the exact list
  per kind is design 49b section 4a) plus the existing origin member `updated_via: "handsfree"` on another origin's
  entry. The undo slot (`lotties.hands-free.last-write`) gains the kinds `paused` / `resumed` (account, baby, time; no
  event id).
- **Not stored, as before:** the audio, the recognised text, the n-best list.
- **No new recipient, third party or server call:** the writes are the existing synced `PUT /babies/{id}/events/{eventId}`;
  the server accepts them with the existing rules (`RunningEventControl`, `AppOrigin.Sanitize`), unchanged.
- **Who sees the change:** everyone who sees that baby sees the paused or resumed timer, as after a tap. On an entry
  made in the app, the origin line reads "Changed by Hands-free" (it read "Finished by Hands-free" before, which would be
  false on a timer that still runs); on an entry an assistant made, the created mark wins and the line still reads
  "Added by Alexa" (Siri, Android), while the payload carries `updated_via: "handsfree"` (`events/AssistantOriginNote.tsx`).
  The policy's sentence is about the mark ("such an entry is marked as changed by hands-free"), not the visible line, and
  holds in both cases.
- **The opt-in does not carry over:** the stored value is now `logs-pauses`; `on` (policy 18) and `logs` (policy 19) read
  as off with "Hands-free changed: it now logs entries and can pause and resume running timers, also ones someone else
  started", and the new explainer says it before she turns it on again. Nobody is opted in to more than she read.

Facts, checked against `feat/handsfree-pause` on 2026-11-28:

| Fact | Where in the code |
| --- | --- |
| The payload is the taps' own (`pausedPayload`, `resumedPayload`, also used by `pauseTimer` / `resumeTimer`); the runner writes with `pauseTimer` / `resumeTimer` and rolls back if the result differs from the plan | `timers/pausePayload.ts`, `db/eventCommands.ts`, `handsFree/handsFreeRunner.ts`, `handsFree/pauseRunner.test.ts` (twin store), `handsFree/onlyWriter.test.ts` |
| Only the running state changes; paused time and count never decrease; a bottle's history only grows; nothing else is changed or filled | `handsFree/handsFreeRules.ts` `pausesOnly`, `handsFree/pauseRules.test.ts` |
| Exactly one candidate or nothing; an ended or deleted entry is never written; other timers are never written | `handsFree/handsFreeRules.ts` `planPauseResume`, tests |
| The app's lock (`canControlTimer`) and the API's rule (`isRunningControlChange`); Viewer and Doctor write nothing | `handsFree/handsFreeRules.ts`, tests |
| Undo never reverts a pause or a resume | `handsFree/handsFreeRules.ts` `planUndo`, `handsFree/lastWrite.ts`, tests |
| The old opt-in values read as off | `settings/voiceTestOptIn.ts`, `voiceLab/voiceLabRoute.test.tsx` |

Version: **minor, policy 20, consent entry `2026-11-28.3`** (design 38 section 2, decision 3, and section 11), approved as
minor by the owner (2026-11-28). Reasoning: no new kind of data, no new recipient, no change of rights, purpose of the
service or controller; the change widens what an opt-in, experimental feature may do on a timer, and the feature asks
again before it does it. Existing consents stay valid (the newest material entry is still `2026-11-15.1`). This is the
recommended default, not a legal review: no lawyer has approved it.

Open points (not decided here): the store forms and App Review notes of sections 21 and 22 should mention pause and
resume when they are written.

## 24. Listening for "lótis" / "Lotties", the wake word mode (2026-11-29, policy 21, docs/design/51-wake-word.md)

Status: **built behind build flags that no published app sets** (web `VITE_WAKE_WORD`, not in `code/web/.env.native`;
Android Gradle `LOTTIES_WAKE_WORD`, off by default and refused by the Mobile release workflow while not `true`).
Android only; never on the web or iOS. Nothing of it has run on a phone yet (design 51 section 3.7, device checklist):
what this section says about native behaviour is the contract and its JVM tests, **UNVERIFIED on a device**.

How the policy handles a feature nobody can reach: as the planned community insights (section 11), the policy states the
facts in the present tense for a build that has it **and** says it is "being prepared for the Android app; it is not
available to the public yet" ("está sendo preparada ... ainda não está disponível ao público"). The test
`dataFlows.test.ts` ("the wake word flow") pins that sentence together with the absence of `VITE_WAKE_WORD` in
`.env.native`: turning the flag on in a published build fails it until the policy is updated (a new version). The words
"test version" / "test build" stay out (the earlier hands-free test, section 21). The owner's own test builds (the
`android-debug-apk-wake-word` artifact, an internal-track build) are covered by the present-tense facts.

What changed for privacy (policy 21, both languages, data row `handsFree`, consents line, microphone note, retention,
device storage):

- **Continuous listening, opt-in per phone.** Off until she turns it on under Settings > Experimental > Hands-free, after
  an explainer with two boxes ("Lotties listens all the time while this is on, screen locked included", "I will tell the
  people at home"; English adds the warning about a person called Lottie). Started by a tap; then the microphone stays
  on, screen locked included, until she stops or pauses it, the session limit (2, 4, 8, 12 h or until she stops), low
  battery (below 15 %, not charging) or sign-out; a notification shows the whole time (native refuses to start or stops
  without it). Anyone near the phone, and the TV, is heard.
- **Where the sound goes.** Analysed inside the Lotties app (Vosk, our own model) to notice the wake word and then the
  command; for the command, the phone's own recogniser may be used, on-device only (`createOnDeviceSpeechRecognizer`,
  `EXTRA_PREFER_OFFLINE`; the Play "another app" question of design 49 section 3.4 stays open). Never recorded, stored or
  sent. The recognised alternatives reach the page in memory, are parsed by the wake rules and dropped
  (`wakeWord/wakeHost.ts`, nothing logged); `dataFlows.ts` `derivedText: 'memoryOnly'`.
- **New stored data on the phone (no new kind on the server):** the per-account choices (`lotties.wake-word.settings`:
  the account key, opted in, language, limit, night tones, listen only); the speech models (no-backup storage, about 33
  MB pt-BR and 41 MB English) and the last-state file (times and a reason code, design 51 section 3.7). Opt-out deletes
  the models and the last-state file (`deleteModel()`); sign-out stops the session, deletes them and the choices
  (`session/endSession.ts` -> `wakeWord/wakeSignOut.ts`); an account switch stops another account's session at mount and
  clears the choices (`session/deviceState.ts`).
- **The entries it writes** are the hands-free ones of sections 22 and 23 (`via: handsfree`, `updated_via: handsfree`),
  through the same single writer (`handsFree/handsFreeRunner.ts` `writeWake`), with the spoken moment as the clock and
  the utterance id as the event id; tier B commands (undo, another origin's timer, an unusual bottle, a noisy wake) only
  after a spoken "sim" / "yes" on a plan made again. Never a medicine (the parsers' refusals; the adversarial corpora run
  through the host on a real store in `wakeWord/wakeHost.test.ts`).
- **A new request, to our own server only:** the model download (`prepareModel(origin, language)`: native builds
  `https://<web origin>/models/wake/<name>-<12 hex>.zip`, size and SHA-256 checked; no personal header, `SourceGuardTest`).
  Like any request it reaches the web server's access log (section 3: nginx logs, already covered by "technical logs").
  The model file is served only from an image built with `WAKE_MODEL=true` (still off, docs/DEPLOY.md).
- **Consent:** the optional consent `wake_word` (`ConsentKind.WakeWord`, wire `wake_word`, `PUT
  /me/consents/optional/wake_word`, answered as `optional.wakeWord`), recorded when she turns the mode on and off
  (`wakeWord/wakeController.ts` `optIn` / `optOut`, through the consent provider's retrying `recordOptional`). The kind is
  stored as text (`user_consents.kind`, 16 characters; `wake_word` is 9): no migration (checked with `dotnet ef
  migrations has-pending-model-changes`). Not listed in Settings > Privacy and data, like `byo_database` (the mode's own
  settings show it).
- **Not stored:** audio, recognised text, n-best lists, the spoken answers (built from the catalog in memory, never with a
  baby, formula, person or medicine name).
- **Recipients:** none new (`recipients: []`).

Version: **minor, policy 21, consent entry `2026-11-29.1`** (design 51 section 7, owner answer Q6: minor + optional
consent + per-device boxes). Nobody re-accepts; no build becomes stale. This is the recommended default, not a legal
review: no lawyer has approved it. LGPD points (art. 14, other people's voices, the household notice) are design 51
section 7; the legal-basis bullet of section 21 is not changed here (open, as design 51 says).

- **Its tests (T5, same policy 21, design 51 section 6.8):** the guided wake test and the listen-only soak log nothing
  and say nothing (a listen-only session: native refuses every claim; the host's listen-only branch answers `ignored`;
  the measurement reaches no writer, `wakeMeasure.test.ts`). **New stored data on the phone:** the soak counters
  (`lotties.wake-word.soak`, per account key: times, counts, engine spellings, confidences, would-be outcome codes,
  pause/stop/error reason codes, battery level and charging, the app process's CPU time; never sound or words), until
  Reset, opt-out, sign-out or an account switch (`clearWakeSettings`). **In memory only:** the guided runs, and the
  recognised text of the test's steps (and of false wakes during them) only while the tester's switch is on (cleared when
  turned off). **Leaves the phone only on her tap:** a report she previews, then shares through the app's share sheet
  (a text file in the app's cache, deleted when the preview closes and at the next start) or copies; it holds the app
  version, phone model and Android version from the WebView's user agent, language, units, state codes, the runs and the
  counters, never an account, session id, member, baby or audio. No recipient of ours, no network call.
  `dataFlows.ts` `wakeWord`: `derivedText: 'memoryUntilExported'`, `testCounters: 'deviceNoSpeech'`. Policy 21 was
  extended in place (not yet published: main is at 20) with the digest of consent entry `2026-11-29.1` updated.

Open points: Play foreground-service and Data safety texts (owner). The iOS mode: section 24.1.

### 24.1 The wake word mode on the iPhone (2026-12-01, policy 22, design 51 section 17, T10)

Status: **built behind the wake variant only** (the web app with `VITE_WAKE_WORD=true` and the Swift package
`code/mobile/ios/Wake`, added to the app by `Wake/scripts/prepare_wake_variant.py` on a CI runner; display name "Lotties
Wake"; internal TestFlight at most, uploaded by hand with the owner's approval). The normal iOS build has neither
(`check-app.sh default` fails on any wake signal). **No Swift of it has compiled or run yet**: what this section says
about native behaviour is the contract (design 51 sections 17.2, 17.3, 17.7) and its Linux tests, UNVERIFIED on a device
until the T10 checklist (design 51 section 17.4, items 7 to 18; owner guide `docs/IPHONE-WAKE-LOGGING-TEST.md`) runs.

What changed for privacy (policy 22, both languages: data row `handsFree`, microphone note, retention, device storage;
`dataFlows.ts` `wakeWordIphone`, a separate on-device flow because its permissions, model and stored data differ from
Android's):

- **Permissions and signal.** Microphone only (no notification: iOS shows its own microphone indicator while the
  `.playAndRecord` session runs); the purpose string is written by the prepare script only. Both Vosk models (wake word
  and command) are bundled in the variant: no download, no request to our server or anyone's. No Apple recogniser: the
  sound is analysed only by Vosk inside the app (D2). Never recorded, stored or sent; the recognised alternatives stay in
  native memory and the JavaScriptCore context (one per session, `console` deleted before the bundle loads), are parsed
  by the core and dropped; they never enter the WebView, a file or a log (no `print`, `NSLog`, `os_log`, `Logger` or
  `URLSession` in the package, a source test). `derivedText: 'memoryOnly'`. No guided test and no listen-only counters
  on the iPhone (D10).
- **Spoken answers.** `AVSpeechSynthesizer` with the phone's offline voice of the session language, played on the
  recording engine; built from the catalog in the core, never with a baby, formula, person or medicine name. After a
  question: the echo guard, a short "answer now" cue (two blips), then the 4 s yes/no window (D7 as built, design 51
  section 17.7). Speaker only: AirPods and other Bluetooth routes are not supported in T10.
- **New stored data on the phone (no new kind on the server).** Under `Application Support/LottiesWake/` (the app
  container, never the widgets' App Group), atomic writes, `completeUntilFirstUserAuthentication`, excluded from backup:
  - `<accountKey>/snapshot.json`, written by the page (`handsFree/wakeSnapshot.ts`, 300 ms debounce): the planning slice
    of the selected baby (its id, the role, the person's id, the built-in kinds the rules use, running timers, the last
    feed, today's finished bottles, the last breastfeed side of 7 days, bed-time markers of 3 h, entries of those kinds
    created in the last 2 minutes, the undo slot, the current formula's id and name, "Time bottle feedings", the unit
    system, whether the core consent is current, the "Ask before logging" choice). Never a note or the family's words
    (`FREE_TEXT_KEYS`), another baby, another kind of entry, an older entry or anything about other members.
  - `<accountKey>/queue.json`, written by native only: parsed commands the core accepted (`id`, account key, baby id,
    spoken moment, `command` kind and slots, tier, `asked`, `confirmedAt`, `preOutcome`, `target` event id, `told` (a
    SHA-256 of codes, numbers, ids and times, never words)), at most 100. Never recognised text or audio.
  - `last-state.json`: times and a reason code.
  - In the page's storage, per account: the "Voice commands not logged" rows (`lotties.wake-word.locked`, at most 50,
    `{id, spokenAt, command, verdict}`), and the choices (`lotties.wake-word.settings`, now with `confirmEveryWrite`).
  The account key is the opaque `wakeAccountKey` (a hash of the device database name), never an e-mail or user id.
- **Lifecycle (verified in the page code: `wakeWord/iosQueueHost.ts`, `wakeSignOut.ts`, `HandsFreeWakeHost.tsx`).**
  Opt-out: drain, stop, delete the account folder, clear the choices and the rows. Sign-out (the button and its dialog):
  stop listening, drain afresh, count the unsynced changes (`settleWakeQueue`), then delete the folder and the last state
  (`stopWakeWordAtSignOut`). An expired session (token) or a lost consent stops listening; the files stay until the
  same account signs in again (then drained, with a current consent only) or another account mounts (`wakeClearOthers`
  deletes every other folder unread; design 51 section 17.5 names this risk). The decline path of the consent screen
  deletes without a drain (no current consent).
- **The entries it writes** are the hands-free ones (`via: handsfree`, `updated_via: handsfree`), written only by the page
  through the single writer (`handsFreeRunner.ts` `drainWakeEntry`, called only from `wakeWord/queueDrain.ts`), with the
  spoken moment as the clock and the utterance id as the event id, synced like any entry. A command whose plan on the
  real data differs from what the phone said (outcome, target or `told`), needs a yes it did not get, is older than 48 h
  or failed three times is not written and is listed. Native never writes an event and never calls the network.
- **"Ask before logging"** (`confirmEveryWrite`, per account and device, default on, both platforms): every write is asked
  first; with tones only (night) or without an offline voice, nothing is logged. The Android row's sentence about which
  commands ask was rewritten for both platforms.
- **Consent:** the same optional `wake_word` consent and explainer (with the iPhone's points). **Recipients:** none.

Version: **minor, policy 22, consent entry `2026-12-01.1`**, in both `consentVersions.json` and
`Lotties.Domain.Consents.ConsentVersions` (main was at 21). Nobody re-accepts. The owner may prefer a material entry:
the mode adds files of a baby's entries kept on the phone, though only in a build nobody outside the owner's TestFlight
has. This is the recommended default, not a legal review.

Open points: everything native is unverified on a device; App Review 2.5.4 (background audio) unanswered (TestFlight
internal only); the App Store privacy labels are unchanged (no data collected by the variant beyond the normal app's).
### 24.2 Check by entry: the ledger of answers about voice entries (2026-12-01, policy 22, design 51 section 17.10)

Status: **designed, built by a separate code package on the same branch family** (V1 to V3; this section is the contract it
must keep, and the words of policy 22 say nothing more). Nothing here is verified on a device.

What the app keeps. In the phone apps only (`isNativeApp()`), for entries made by the hands-free mode (`via: handsfree`:
listening for "Lotties" on Android and iPhone, and tap and speak), the person may say in the app whether each was logged
right, and may tap "I spoke and nothing happened" for a wake attempt that logged nothing. Each answer is a row of a list on
the phone: the kind written (`bottle`, `nursing`, `sleep`, `diaper`), the source (`wake` or `tap`), whether a spoken "yes" was
asked and answered, the verdict (`right`, `wrong_kind`, `wrong_value`, `not_requested`, `undone`, `deleted`, `edited`), the
kind she meant (only for `wrong_kind`), the moment spoken and the moment checked, and, on every row, the platform and the
language; a `missed` row also holds its exact time. Each row carries the local hashed account key of the phone
(`BabyRoutineDb-<16 hex of SHA-256 of issuer|sub>`), which is never reported or sent. A local `eventId` exists only to replace a weaker automatic row by a tap and never leaves the phone.
Closed sets per field; anything else is dropped on read.

Windows and automatic verdicts: an entry is offered for checking for 7 days; the signals `undone` (hands-free undo),
`deleted` and `edited` are recorded automatically only within 24 h of the entry, and a tap replaces them.

What it never holds: words said or heard, the values the entry recorded (amounts, times, durations; only when it was spoken or checked), notes, a baby's id or name, a person's name,
audio, a confidence, a device identifier, an account id or e-mail.

| Question | Answer |
| --- | --- |
| Where | the phone, per account (a storage key next to the undo slot); never the server, the Lotties backup file (`lotties-backup`) or account export, or a widget (the phone's own OS backup is claimed neither way) |
| How much and how long | at most 500 rows, oldest dropped; until sign-out, an account switch or "Clear results"; not at opt-out of hands-free (the results can still be shared or cleared after hands-free is switched off; code fix coming from V3, the policy already says so); account deletion clears it with the other local data |
| Sync | none: no route, no outbox row, no field of an event; the checked entry itself is unchanged by the answer |
| Leaves the phone | only on "Share results": a text report through the system share sheet, or copied to the clipboard with "Copy results" (counts per source and kind, rates, app version, platform, language, the rows without `eventId`; no account, baby or text), the person's own action, to where she chooses; the report file written in the app cache for sharing is not deleted right after sharing (Android receivers may read it later); it is removed on "Clear results", a new share, sign-out, an account switch or account deletion (code fix coming from V3); we receive nothing, and the text says the mode is not proven accurate |
| Third parties and recipients | none added; the share sheet is the phone's own |
| Sound | unchanged: never recorded, stored or sent |
| What it is not | not a learning loop: nothing changes a threshold or a rule from the answers, and the policy must never say the app learns from them |

Policy 22 (both languages), as extended in place before release (main was at 21 on 2026-12-01, so no version was spent):
the hands-free row of "What we collect" gets the "Checking entries" sentences, retention gets the clearing rule, and "Cookies
and storage on your device" gets one list item; `dataFlows.ts` `voiceCheckResults: 'deviceUntilCleared'` on the three phone
flows (`handsFree`, `wakeWord`, `wakeWordIphone`), pinned in `dataFlows.test.ts`; `textDigest` of `2026-12-01.1` updated in
`consentVersions.json` (the C# `ConsentVersions` holds no digest, so it is unchanged). Classified **minor** like the rest of
22: it adds a local list of verdicts about the person's own entries, with no new recipient. The owner may prefer material
together with the rest of 22 (it adds a kind of stored data on the phone); nobody re-accepts a minor entry.

Risks and open points: the policy names the buttons ("Right", "Wrong", "Share results", "Clear results", "I spoke and
nothing happened") and the words must match the screens (en and pt-BR); a change of what a row holds is a policy change
(`dataFlows.ts`, this section, the version); the report may be forwarded by the person to anyone, and holds only the closed
fields.


### 24.3 Night notification, two new questions, pooled reading (2026-12-07, policy 22 extended before release, design 51 section 18)

Status: built on the branch `feat/wake-intent`; the Swift side has not compiled or run (Windows), nothing is verified on a
device.

- **Night notification (iPhone wake variant only).** With tones only, the sentence the phone did not say (an answer, a
  refusal, "logged", or "nothing logged: in night mode I can't ask you to confirm") is posted as one local notification by
  `Sources/LottiesWake/WakeNotifications.swift` (`UNUserNotificationCenter`, `trigger: nil`, fixed identifier, so a new one
  replaces the last; no sound, `interruptionLevel .passive`). No push, no server, no APNs token, no recipient: the text is
  made and shown on the phone. Posted only when the status is authorized, provisional or ephemeral; at the start of a night
  session with the status not determined the app asks iOS for notification permission with the system dialog (owner decision
  2026-12-07, so the text can show on the lock screen; the person can say no or turn them off). Removed at sign-out, account switch, opt-out and a
  consent stop (and at `wakeClearOthers`). Its text is the speech sentence, under the same rules (no baby name unless
  `sayBabyName`, no formula or medicine name, never the wake word). What is new for privacy: the text can be read on the
  lock screen or in the Notification Center by anyone holding the phone, depending on the iPhone's own "Show Previews"
  setting; a spoken answer was heard by the room once, a notification stays until removed or replaced. Listen-only and the
  day never notify. `dataFlows.ts` `nightNotice: 'localQuiet'` on `wakeWordIphone`, with `permissions`
  `['microphone', 'notifications']`.
- **Two more read-only questions** (tap and speak and the wake word, both platforms): the last diaper (optionally of a
  kind) and the running or last sleep, answered from data the phone already holds (the local store; on the iPhone the
  snapshot, which already listed "the last ... sleeps and diaper changes": it now keeps the newest past diaper of each
  stored content and the newest past sleep session, nothing else). No new kind of data, no new recipient.
- **Pooled reading of the recogniser's alternatives** (`handsFree/wakeIntent.ts`): in memory only, same inputs as before;
  nothing stored or sent.

Policy 22 (both languages) is extended in place, as section 24.2 was (main is still at 21, so no version is spent): the
hands-free row says "four questions" with the two new ones, and the iPhone part gets the night notification sentence;
`dataFlows.test.ts` pins the new words; `textDigest` of `2026-12-01.1` updated (the C# `ConsentVersions` holds no digest).
Classified **minor**: a local, quiet notification of a sentence the person asked for, with no new recipient. If policy 22
had already reached people outside internal TestFlight, this would instead need a new minor entry (23) in
`consentVersions.json` and `ConsentVersions.cs`.

### 24.4 Medicine commands in the wake word mode (2026-12-07, policy 22 extended before release, design 51 section 18.7)

Status: built on the branch `feat/wake-medication`; not run on a phone, the Swift side unchanged and not compiled here.

- **What it does.** Owner decision 2026-12-07: the wake word mode (Android and the iPhone variant) gets Alexa's two medicine
  commands, with Alexa's limits (design 32 section 5.4). "dei o remédio" / "gave the medicine" logs the dose the app's
  "Give now" button logs (the registered medicine, prescription and dose, copied; nothing computed, checked or suggested),
  only when exactly one medicine with a fixed dose is active, and only after a spoken "sim" / "yes" whatever "Ask before
  logging" says (tier B reason `medication`; the Android write and the iPhone drain refuse without it). At night (tones only)
  it is not logged. "tem algum remédio para dar" / "is any medicine due" reads the family's own reminders (count due and the
  next time within 12 hours), and every answer ends with the reminder notice. Tap and speak still refuses every medicine.
- **What is new for privacy.**
  - The dose entry is the same record the app's button writes, marked `via: handsfree`, synced like any entry: no new kind of
    data on the server, no new recipient.
  - Spoken answers and the night notification never hold a medicine's name, an amount, a unit or an interval (stricter than
    Alexa: no name even with `sayMedicineNames`).
  - The iPhone snapshot file (section 24.1) now also holds, for the selected baby: the active prescriptions' internal ids
    (medication id and prescription id), whether each dose is per kg, and the reminder facts (when computed, how many due, the
    next time, until when the answer holds). Medication entries of the last 2 minutes (and any dated in the future) are in
    the snapshot's events with their payload cut to the two ids (`withoutMedicineDetails`). Never a name, an amount, a unit,
    a schedule or an interval. The queue file holds the command kind `log_medication` only (no value). Same storage, same
    deletion rules as section 24.1.
  - Tester round (2026-12-08, design 51 section 18.7 item 9): each listed medicine also carries `revision`, and a queued
    dose the revision it planned: 32 hex digits of a SHA-256 keyed by the local database name (not in the files) over the
    prescription and medicine (ids, name, dose amount, unit, per-kg flag, rounding step). It is opaque (no name, amount or
    unit can be read or guessed from it) and only lets the page see that the prescription or medicine changed. The list
    also carries `medicinesValid`, the start and end of the local day it was read for. Both are internal codes and times of
    the same kind as the ids and reminder times already described; the policy's words ("internal codes without a name or
    a dose") still hold, so the policy text and its digest are unchanged. That a baby has an active medicine is health data; it was already in the app's local store
    on that phone, readable by the same account.
  - Android: the page reads the medicines and prescriptions of its own local store at plan time; nothing is stored or sent.
- **Policy.** Policy 22 (both languages) is extended in place, as sections 24.2 and 24.3 were (main is still at 21, so no
  version is spent): the hands-free row gets one sentence on the two medicine commands and the snapshot sentence names the
  medicine codes and the reminder count and time; "It never logs a medicine" stays, as it describes tap and speak.
  `dataFlows.ts` gets `medicines: 'doseAfterYes'` on `wakeWord` and `wakeWordIphone`, `dataFlows.test.ts` pins the words;
  `textDigest` of `2026-12-01.1` updated (the C# `ConsentVersions` holds no digest). Classified **minor**: the family's own
  records, on their own phone, written the way the app writes them, with no new recipient and no new server-side data; the
  feature is in no published build. If policy 22 had already reached people outside internal TestFlight, this would instead
  need a new minor entry (23) in `consentVersions.json` and `ConsentVersions.cs`.

### 24.5 Admin-published voice phrases (2026-12-08, policy 22 extended before release, docs/design/53-voice-synonym-catalog.md)

Status: built on the branch `feat/voice-catalog` (V1-V10); server routes behind `VoicePhrases:Enabled` (off by default,
then the server serves the empty version 0); not run on a phone.

- **What it does.** A holder of the realm role `lotties-voice-admin` publishes whole phrases mapped to existing hands-free
  commands with fixed values (never undo, delete, medicine or a new command). One global list per version, the same for
  every user.
- **What is new for privacy.**
  - Download: the phone apps of a hands-free build (`VITE_VOICE_LAB`, never the web app) call `GET /api/v1/voice-phrases?schema=1`
    at most hourly while online and at the start of a wake session (`voice/phrases/phraseCache.ts`). It is the ordinary
    signed-in request of the app (the access token, plus `If-None-Match` with the cached ETag); it carries nothing about a
    baby, a record or what was said. The server keeps nothing per request (no table is written by this route); only the
    usual technical logs. Our own server, no third party.
  - On the phone: the document is kept in the account's Dexie store (table `voicePhrases`, one row: ETag, document, fetch
    and check times), deleted with the store at sign-out. On the iPhone the page also copies the kept entries into the
    wake snapshot file (`phrases` member, design 53 section 5.8), which follows the snapshot's storage and deletion rules
    (section 24.1). The Voice commands page shows the cached list ("Also understood", `assistants/AlsoUnderstood.tsx`),
    reading only the local copy.
  - Speech: nothing changes; no word heard is sent or stored because of this list. The admin's try box runs in the
    browser and sends nothing.
  - Server, staff data (like the board, section 10a): `voice_phrase_versions.published_by_user_id` and
    `voice_phrase_changes.actor_user_id` hold the admin's `users` row id (no name snapshot; the admin screen shows the
    current display name by join). Account deletion nulls both (`EfAccountDataEraser.AnonymizeVoicePhrasesAsync`,
    `AccountErasureTests.Rules` `Clear`); the phrases stay, as they are global. The change log also keeps the entries'
    before/after values and the browser check report (bundle id and warnings), none of it personal. Phrases must never hold
    a name, place or health detail (the admin dialog says so; the server refuses medicine words; names cannot be detected).
- **Policy.** Policy 22 (both languages) extended in place, as sections 24.2 to 24.4 were (main is still at 21): the
  hands-free row gets the extra-phrases paragraph (global list, our server, usual sign-in, nothing sent, kept until replaced
  or sign-out, the iPhone copy, never medicine/undo/delete, tap to speak only confirmed phrases and questions, the team
  audit and its removal at account deletion), the "asks yes" list gains "a phrase Lotties added recently", the iPhone
  snapshot sentence names the list, and "Stored on your device" gets one line. `dataFlows.ts` gets
  `addedPhrases: 'globalListOwnServer'` on the three voice flows, pinned by `dataFlows.test.ts`. `textDigest` of
  `2026-12-01.1` updated (the C# `ConsentVersions` holds no digest). Classified **minor**: no data about the person or the
  baby, no new recipient. If policy 22 had already been released, this would need a new minor entry instead.

### 24.6 The Live Activity on the lock screen, and the voice quality (2026-12-09, design 51 section 18.10, T11; policy wording pending)

Status: built on the branch `feat/wake-bottle`; the Swift side compiles only in `ios-wake.yml`, nothing is verified on a
device.

- **Live Activity (iPhone wake variant only, on-device surface).** While a session runs, `Sources/LottiesWake/
  LiveActivity.swift` shows one Live Activity (ActivityKit, iOS 16.2+) on the lock screen and in the Dynamic Island: the
  listening state ("Ouvindo", "Pode falar", "Escuta pausada"...) and, for 30 s or until the next wake, the last command's
  result ("Na fila", "Anotado", "Não anotei" with the core's reason) with a short label of the command ("Mamadeira 120 ml",
  "Fralda de xixi", "Dose de remédio dada"). Made and updated on the phone: `pushType: nil` (no push token, no APNs, no
  server), no alert, sound or vibration, no buttons, no recipient. Ended at the stop, at sign-out, account switch, opt-out
  and a consent or role stop; any left by a killed run is ended when the app starts. Content limits are the night
  notification's (24.3, 24.4): the core's own words and labels only; never a baby's, formula's or person's name, free text
  or what was heard; a medicine dose shows only that a dose was given, never a name, amount, unit or interval. What is new
  for privacy: like the night notification, anyone who sees the phone can read the last result while it shows, now in the
  day as well; the person can turn Live Activities off for Lotties in the iPhone's settings (then the wake tone plays as
  before). `dataFlows.ts` `lockScreenActivity: 'localQuiet'` on `wakeWordIphone`, pinned by `dataFlows.test.ts`. The
  setting "Beep when listening" is a choice kept with the other wake choices on the phone (no new data).
- **Voice quality.** The phone speaks with the best installed voice of the session language (premium, enhanced, then the
  default). The status, the settings line, the wake report and the saved diagnostic carry the quality code only
  (`premium`, `enhanced`, `default`), never the voice's name; nothing is downloaded or sent by the app (the person may
  download a better voice herself in the iPhone's settings).
- **Policy: pending, no version spent here** (orchestrator's instruction for this change). Proposed wording for the
  hands-free row's iPhone part, after the night notification sentence, to be added with the next policy text change
  (minor: a local, quiet display of what the person asked for, no new recipient; if policy 22 has already reached people
  outside internal TestFlight, a new minor entry in `consentVersions.json` and `ConsentVersions.cs` and a new
  `textDigest`):
  - en: "While it listens, the lock screen (and the Dynamic Island) shows its state and the result of the last command,
    such as “Queued: Bottle 120 ml” or “Not logged”, never a name, the words you said, or a medicine's name, amount or
    interval; it is made on the iPhone itself and sent nowhere, anyone who sees the phone can read it, you can turn Live
    Activities off for Lotties in the phone's settings, and it ends when listening stops, you sign out, switch account or
    turn the mode off."
  - pt-BR: "Enquanto ela ouve, a tela bloqueada (e a Dynamic Island) mostra o estado e o resultado do último comando, como
    “Na fila: Mamadeira 120 ml” ou “Não anotei”, nunca um nome, as palavras que você disse nem o nome, a quantidade ou o
    intervalo de um remédio; isso é feito no próprio iPhone e não é enviado a lugar nenhum, qualquer pessoa que vir o
    celular pode ler, dá para desligar as Atividades ao Vivo do Lotties nos ajustes do celular, e ela termina quando a
    escuta para, quando você sai da conta, troca de conta ou desliga o modo."
  - The sentence "On the iPhone, it asks only for the microphone, with no notification" stays true (a Live Activity needs
    no notification permission); the beep sentence ("After a question the phone beeps") is unchanged (the yes/no cue).

### 24.7 The lock screen widget "Comandos" (2026-12-09, design 51 section 18.11, T13; policy wording pending)

Status: built on the branch `feat/wake-widget`, iPhone wake variant only; the Swift side compiles only in
`ios-wake.yml`, nothing is verified on a device.

- **No new data, data flow, recipient or third party.** Diaper and Asleep / Woke up run the intents the home screen
  widgets already run: an entry appended to the App Group outbox with a client id, drained by the app into the normal
  local store and sync (as a tap on any Lotties widget). Speak opens the app on the hands-free page, which listens once
  through tap and speak: the same on-device recognition, nothing recorded, stored or sent, the same runner and rules
  (it never logs a medicine). The widget reads the snapshot the widgets already read and shows only fixed words: never
  a baby's or a person's name (it reads none), no medicine, nothing heard. A widget on
  the lock screen is a "Lotties widget" for the silent widget refresh the policy already names ("on your home screen
  (or, in the iOS app, on your lock screen)"), so `dataFlows.ts` and its test are unchanged.
- **What changes for the person.** The microphone still listens only after a tap to speak, now also the widget's Speak
  (the iPhone asks to unlock and the app opens first). While listening for "lótis" / "Lotties" runs, that tap pauses it
  for the one command and it listens again afterwards (the Live Activity shows "paused" for those seconds). Anyone with
  the locked iPhone may tap Diaper or Asleep / Woke up if iOS runs those intents without unlocking (unverified; the
  intents keep the default authentication policy, as the home screen widgets' buttons and Siri's do).
- **Policy: pending, no version spent here** (orchestrator's instruction). The present text stays true. Proposed
  clarification for the hands-free row, to be added with the next policy text change (minor: no new data or recipient):
  - en, after "The microphone listens only after you tap to speak": "(in the app, or Speak on the iPhone lock screen
    widget, which opens the app first; if listening for “Lotties” is on, it pauses for that one command and then listens
    again)".
  - pt-BR, after the matching sentence: "(no app, ou em Falar no widget da tela bloqueada do iPhone, que abre o app antes;
    se a escuta de “lótis” estiver ligada, ela pausa para esse comando e depois volta a ouvir)".
