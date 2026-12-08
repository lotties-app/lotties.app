# 53. Admin-editable voice phrases (design, 2026-12-07)

Design only, nothing built. Base: `feat/wake-medication` at 7d73c4f1 (the wake parser with the medicine sentences,
design 51 section 18.7). Related: design 49b (tap and speak), 51 (wake word), 36 (board roles), 18 and 28 (files served
with an ETag), 33 (privacy audit), 38 (consent gate).

Naming: the feature is called **voice phrases** in code and routes (`VoicePhrase*`, `/api/v1/voice-phrases`), not
"voice catalog", because `catalog` is already the medicine catalog (`/api/v1/catalog/products`) and `VoiceCatalog.kt`
is the Android shortcut catalog (`code/mobile/android/app/src/main/java/app/lotties/app/voice/VoiceCatalog.kt`).

## 0. In short

- An admin entry is a **whole phrase** in one language mapped to **one existing command with fixed values**, for
  example "fralda de caca" -> diaper, dirty. The only variable part allowed is one `{amount}` slot in a bottle phrase
  ("mamá de {amount}"). Admins cannot add single words to the lexicon (section 2).
- A phrase can only **teach a sentence the parser does not understand today**. It never changes the meaning of a
  sentence the parser already reads, and it never lifts a refusal the parser makes on purpose. Medicine words,
  negation, delete, undo, other times and the wake word are refused before the phrase list is ever looked at
  (section 2.5).
- Storage: three tables in the Lotties database (the draft entries, the published versions, the change log), published
  as one immutable JSON document per version. A rollback publishes an old document again as a new version number
  (section 3).
- Delivery: `GET /api/v1/voice-phrases` with an ETag, cached in Dexie like the age norms. Android's live page reads it
  from Dexie. The page copies it into the iPhone snapshot file so the locked phone can read it. Extra Vosk grammar
  phrases go to native in a separate list, and native **drops** any extra phrase that has a word its model lacks
  instead of failing (section 5).
- Checks run in three places: the server (structure, refused words, the adversarial corpus, in C#), the admin's browser
  (the full TypeScript check plus a "try this phrase" box), and **every phone** before it uses an entry, with its own
  parser version. The phone's check is the one that decides (section 4).
- A phrase that writes adds a new tier B reason, `added_phrase`: the wake mode asks for a spoken "sim" until an admin
  marks the phrase trusted, and tap and speak refuses it until then. Questions are answered at once (section 2.5).
- Not affected: Alexa (its models are published to Amazon), MCP (its tools are structured, there are no phrases), and
  the medicine sentences of `wakeMedication.ts` (still fixed in code).

## 1. What the code says about the assumptions

| Told to the owner | What the code shows | Verdict |
| --- | --- | --- |
| The owner "already has an admin role in Keycloak" | The API knows exactly three realm roles: `lotties-board-reader`, `-writer` and `-admin` (`code/api/src/Lotties.Api/Board/BoardClaims.cs:31-36`). `BoardRoleClaimsTransformation` (`:116-140`) maps only those and drops every other realm role. The web learns board access only from `GET /board/me` (`code/web/src/board/boardApi.ts`). No other admin role exists in the API or the web: the ANVISA import is a CLI tool, and `Auth:AdminClientId` is a service client, not a role. | The role he means is either `lotties-board-admin` or a Keycloak console role that never reaches the API. See Q1. |
| Versioned list downloaded with an ETag and cached, so it works offline and with the iPhone locked | The age norms and the vaccine schedule are embedded files with a SHA-256 ETag and a 304 (`Lotties.Application/AgeNorms/AgeNormsProvider.cs:50-54`), cached in Dexie and revalidated daily or hourly (`code/web/src/ageNorms/ageNormsCache.ts`, `vaccines/scheduleCache.ts`). The locked iPhone cannot read Dexie: the JavaScriptCore core keeps no state and sees only the files native passes to it (`wakeWord/core/coreContract.ts`, `decide` takes `snapshot` and `queue`). | Correct for the web and Android. On the iPhone it works only if the page copies the list into the snapshot file (section 5.3). |
| Publishing is blocked if any sentence of the adversarial corpus would start writing | The parser and the corpus are TypeScript and JSON (`handsFree/adversarialCorpus*.json`, run by vitest). The API is .NET and has no JavaScript engine. | Can be kept, because entries are exact phrases. The corpus check becomes an exact comparison that C# can make from exported normalized data. The full "would the pipeline write" check can only run in TypeScript, which means the browser and the phones (section 4). |
| Rollback to a previous version | Nothing like this exists yet. The nearest are the community statistics releases (`CommunityStatisticsRelease`: Pending, Active, Superseded). | Kept, as "republish an old version as a new number", so ETags and caches only move forward. |
| An admin phrase that writes always asks for a spoken "sim" until trusted | The wake mode already asks before **every** write by default: `always_ask` (design 51 D6) is on unless the person turns it off. Tap and speak has no spoken "sim" at all: `TAP_TIER_B` in `handsFree/tapRules.ts` refuses every tier B reason except undo and someone else's timer. | Kept. The new rule changes the outcome only for people who turned "Ask before logging" off. In tap and speak, an untrusted phrase that writes is refused. |
| Medicine, negation and never-delete stay locked in code | `parseCommandStrict` refuses medicine words before any other reading (`voice/strictParser.ts`, `medicineSaid` runs first). Negation, delete and undo are refusals of the tap parser that the strict parser keeps. | Kept: the phrase list is looked at only after these refusals, and only for the reasons listed in 2.5. |
| Alexa is not affected | Alexa intents and samples are published to Amazon. `handsFree/wakeAlexaCoverage.test.ts` only maps Alexa intents to wake commands. | Correct. MCP is not affected either. |
| The recogniser only hears words its model knows, so the admin screen must warn about unknown words | True only where Vosk is used: stage 1 and the yes/no stage everywhere, stage 2 on the locked iPhone, and Android without the on-device system recogniser. The Android 13+ system recogniser and the iPhone in the foreground (`SFSpeechRecognizer`) have open vocabularies (design 51 section 2.5). Worse than unheard: native **fails closed** today on any grammar word missing from the model. Android `LottiesWakeService.prepare` stops with `MODEL_PROBLEM`. iOS `WakeService` throws `wordsMissing` and stops with `.modelProblem`. | Partly wrong. One unknown admin word would stop the whole wake mode in that language for every Vosk user. Native must drop extra phrases with a missing word instead (section 5.4). The admin warning is a convenience, not the safety net. |

## 2. What an admin entry is

### 2.1 The two models

| | Word-level synonym ("caca" joins `lexicon.dirty`) | Whole phrase -> existing command with fixed values |
| --- | --- | --- |
| Effect of one entry | The word joins a **role** of `voice/lexicon.ts` and the closed vocabulary of `voice/strictLexicon.ts`. The parser combines roles (lexicon.ts header: "so phrasings the tests never saw still parse"), so the entry takes part in every sentence that combines it with any of the ~600 other words. | Exactly the sentences equal to the phrase, plus, for an `{amount}` phrase, the same sentence with each number. A finite set that can be listed completely. |
| What nobody tested | Words added to `fillers` are skipped everywhere: "mãe" as a filler makes "a mãe dormiu" log the **baby's** sleep. A word added to `start` ("bora") makes "bora dormir" (a plan) a sleep start, and the same for every feed word. The strict parser's safety rests on its closed vocabulary (`unknown_word`), and every added word weakens it in combinations no vector covers. | Nothing outside the phrase changes. The vectors, the corpus and every built-in reading stay as they are, by construction (rule T in 2.5). |
| Numbers | They come free, but so do "duas mamá" (a count) and "mamá de 2 anos". | One typed slot, read by the parser's own number reader (2.4). |
| Precedent | none | `handsFree/wakeMedication.ts`: whole sentences only, "nothing before, between or after", for the same reason. |
| Admin effort | One entry covers many phrasings. | Every phrasing is its own entry. Section 6 lets one form add variants. |

**Recommendation: whole phrases** for v1 and probably for good. Word-level synonyms would need the full vector and
corpus suite re-run against every combination, which no publish step can do.

### 2.2 An entry

`{ id, language: "pt-BR" | "en", phrase, intent, slots, trusted }`

- `phrase`: lower-case words in Unicode NFC, separated by single spaces, written as the speech model writes them
  (the `commandGrammar.ts` phrase rule: accents in pt-BR). Letters of the language only: no digits, no apostrophes, no
  punctuation. 1 to 8 words and at most 60 characters. At most one `{amount}`, and only for `bottle`.
- `intent`: a key from a registry in code (2.3), stored as text and never as a number.
- `slots`: the fixed values the intent takes, checked against the intent's schema in code: no extra key, values from
  that schema's choices only.
- `trusted`: false when the entry is created. It can be set only on an entry that is already published.

### 2.3 Intents in v1

| Intent (`HandsFreeCommand.kind`, `voice/commandParser.ts`) | Fixed slots | In v1 |
| --- | --- | --- |
| `bottle` | `content`: null, `formula` or `breast_milk`. `{amount}` is required. | yes |
| `nursing_start` | `side`: null, `left` or `right` | yes |
| `nursing_stop`, `sleep_start`, `sleep_end` | none | yes |
| `diaper` | `diaper`: `wet`, `dirty` or `both` | yes |
| `pause`, `resume` | `target`: null, `nursing`, `bottle` or `sleep` | yes (someone else's timer is already tier B `others_entry`) |
| `ask_milk_today`, `ask_last_feed`, `ask_last_sleep` | none | yes (read only) |
| `ask_last_diaper` | `diaper`: null, `wet`, `dirty` or `both` | yes (read only) |
| `undo` | | **no**: never delete, owner rule |
| `log_medication`, `ask_medication_reminder` | | **no**: medicine by voice stays in code (`wakeMedication.ts`) |
| session controls ("pare de ouvir") | | no: they are part of the wake form, not commands |

### 2.4 Numbers: the `{amount}` slot

- `"mamá de {amount}"` with `slots: { content: null }`. On the phone the slot matches exactly one number token, as
  `voice/tokens.ts` reads it (digits or number words, the same reader the built-in bottle uses). An optional volume
  unit word of the lexicon may follow it ("ml", "mililitros", "oz", "onças"). The words around the slot must match
  exactly.
- The amount follows the built-in rules unchanged: a bare number is ml in the metric system and fl oz in the US one,
  and a unit that is said wins. Storage is ml. Outside 1-500 ml the outcome is `out_of_range`. 20 ml or less, above
  300 ml, or an n-best list that disagrees on the amount stays tier B (`small_bottle`, `large_bottle`,
  `amounts_disagree`). The command produced is the ordinary `{ kind: 'bottle', amountMl, content }`, so the rules,
  the queue and the writer see nothing new.
- A phrase may not contain a number word or a unit word except right after the slot. This keeps "uma" and "um" as
  words, never numbers, and means a phrase never fixes an amount.
- **Measures fail closed** (fixed 2026-12-08 after a tester's report: "baba of {amount} cups" with US units wrote a
  59 ml bottle, because the parser read "cups" as a plain word and the number as fl oz). Right after the slot only a
  volume unit word or one of a short per-language list of words that cannot be a measure may stand (pt-BR: de, da,
  do, no, na, com, pra, para, leite, fórmula; en: of, in, with, for, formula, milk, breast, breastmilk, pumped,
  expressed); nothing after the slot is fine. Anything else there is `locked_measure`. The measure words the bottle
  does not read (pt-BR scoop, colher, colherada, colherinha, medida, medidinha, medidor, xícara, copo, copinho, concha,
  dosador, pitada and their plurals; en scoop, scoopful, cup, cupful, spoon, spoonful, tablespoon, teaspoon, tbsp, tsp,
  glass, dropper, measure, pint, pinch and their plurals) are `locked_measure` anywhere in any phrase. Dose words
  ("dose", "gotas", "drops") were medicine words already. So "mamadeira de {amount}", "{amount} ml de fórmula",
  "bottle of {amount}" and "{amount} of formula" pass this rule, and "{amount} fl oz" does not (write "{amount} oz").
- Grammar: one `{amount}` phrase expands the way `bottlePhrases()` / `enBottlePhrases()` in
  `handsFree/commandGrammar.ts` do, which is about 1,550 phrases. The current files have 1,690 (pt-BR) and 1,732 (en)
  phrases, and the cap is `COMMAND_GRAMMAR_MAX_PHRASES` = 20,000. Limit: **4 `{amount}` phrases per language**, which
  adds at most about 6,200 phrases.

### 2.5 Where the phrases are read, and what stays locked

Phrases are read by one pure module, `voice/phrases/` (`phraseMatch.ts`, `phraseGate.ts`, `phraseFormat.ts`), through
one optional argument. `voice/commandParser.ts` stays unchanged, as the strict parser's rule already requires.

1. **Order.** The wake form is stripped, then the built-in reading runs: `parseCommandStrict` for pt-BR, and
   `tapReadingOf` for English and for tap and speak. The list is consulted only when that reading is `not_understood`
   with a **teachable** reason:
   - for intents that write: `no_intent`, `unknown_word`, `diaper_kind`, `stray_number`;
   - for read-only intents: the same reasons plus `question`.

   The first task pins this list with tests. Every other reason is final: `medication`, `negation`, `delete`,
   `undo_alone`, `time`, `report`, `state`, `fragment`, `cut_short`, `count`, `bare_stop`, `no_running`, `side_alone`,
   `conflict`, `bottle_word` and the rest. Medicine words are checked first in `parseCommandStrict`, so a medicine is refused
   before any phrase is tried.
2. **Exact match.** The tokenized words (`strictParser.tokenized`, as in `medicationCommandIn`) must equal the
   phrase's words. There is nothing before, between or after them, and no question mark when the intent writes.
3. **Rule T (teach, never change).** An entry is valid only when the phrase's own reading without the list, alone and
   after every wake form, is a refusal with a teachable reason. When the tap parser v0 (`parseCommand`) reads a command
   in the phrase, the entry's command must be that same command. Examples:
   - "pronto" -> `sleep_end` is refused: it is a bare stop, which is a deliberate refusal (`bare_stop`, or
     `no_running` when nothing runs).
   - "lado esquerdo" -> `nursing_start` is refused, because `side_alone` is deliberate.
   - "dormiu no berço" -> `sleep_start` is allowed: the tap parser reads `sleep_start` and only the closed vocabulary
     refuses it.

   A phrase never lifts a deliberate refusal (orchestrator decision, 2026-12-08, during V2). Tap and speak's word rules
   (`voice/tapParser.ts` `tapRefusal`: an order to someone else, a comment on how much or on the day, a sentence cut
   short, a question tag, "já"/"yet") only run when the strict parser read a command, so a teachable refusal would skip
   them. Rule T therefore also runs `tapRefusal` on the phrase with the **entry's own command**, and refuses the entry
   when it refuses. And a `diaper_kind` refusal is teachable only when the phrase has at least one word outside the
   closed vocabulary: "fralda de caca" is kept, a bare "fralda" mapped to one kind is not (the parser asks which kind
   on purpose). Refused by this: "troca a fralda (de caca)", "change the (stinky) diaper", "fralda", "fez muito caca",
   "fez caca hoje", "fralda de caca de", "stinky diaper today", "conked out right". Still kept, a lexicon gap rather
   than a rule T one: "she pooped a ton" ("ton" is no quality word).
4. **n-best.** A match only changes how that one alternative reads. `decideAlternatives` and `decideTapAlternatives`
   then run unchanged: the best alternative decides, and a medicine word, a negation or a different command in any
   alternative refuses. The pooled reading (`handsFree/wakeIntent.ts`) never uses phrases in v1, so a phrase acts only
   when it is the best alternative heard exactly.
5. **Tier.** A matched entry that writes and is not trusted adds the tier B reason `added_phrase`. It goes into
   `TIER_REASONS` (`wakeRules.ts`) and passes the queue's `asked` validation (`wakeQueue.ts:333`). `TAP_TIER_B`
   refuses it in tap and speak (`not_understood`, `added_phrase`): the record does not compile without an entry for
   it, which is the guard. As built (V2): tap and speak's `understand` reads only questions and trusted phrases
   (`phrasesForTap`), so an untrusted phrase that writes gets the built-in refusal it gets today; the
   `TAP_TIER_B.added_phrase` entry is the guard behind it, `low_confidence` like the other "never reached" entries, so
   no new answer text was needed. A dedicated answer ("a phrase Lotties added recently: use the wake mode") would need
   a `TapReason` and strings in `voiceLab.json` and `wakeWord.json`; that copy is open. A trusted entry follows the ordinary tiers, `always_ask` included. Other tier B reasons
   still apply: `may_be_question` is computed on the words heard, and the bottle limits stay. Read-only intents are
   answered at once.
6. **Locked words.** A phrase may not contain any word from these classes of the live lexicon:
   - negation, medicine and dose (`lexicon.medication`, `strict.medicine`, `doseVerbs`, `doseContext`);
   - delete and undo;
   - other days and report words;
   - time units, number words, and unit words outside the slot;
   - wake spellings, ask forms and request verbs (`wakeLexicon.ts`);
   - the yes/no confirmation words (`wakeConfig*.json`) and the session-control words;
   - question words, for intents that write;
   - other ways to say undo (added 2026-12-08): pt-BR "cancela" (and cancelar, cancele, cancelei, cancelou,
     cancelado/a), "esquece" (esqueça, esquecer, esqueci), "deixa pra lá" (deixa/deixe pra/para lá), "engano"
     ("foi engano", enganei, enganou), "errei" (errou, errado/a, erro), "ops", "opa"; en "cancel", "scratch",
     "oops", "whoops", "mistake", "nevermind", "never mind", "wrong one", "my bad". They are part of the `undo`
     class, so a sentence holding one is also refused before any phrase is tried (`holdsHardRefusal`);
   - another person (`person`, added 2026-12-08; section 2.1): pt-BR mãe, mamãe, mainha, pai, papai, painho, vó, vô,
     vovó, avó, avô, avós, irmã, irmão and plurals, tia, tio, titia, titio, prima, primo, vizinha, vizinho,
     vizinhos, madrinha, padrinho, babá, marido, esposa; en mom, mommy, mum, mummy, mama, mother, dad, daddy, papa,
     father, grandma, grandpa, granny, grandmother, grandfather, nana, sister, brother, sibling, aunt, auntie,
     uncle, cousin, neighbor, neighbour, nanny, babysitter, husband, wife. "leite da mãe" stays allowed: the tokenizer
     reads it as breast milk (`voice/tokens.ts`), so the class carries it as an `except` sequence. No built-in or
     documented phrase needs any of these words;
   - measures the bottle does not read (`measure`, section 2.4).

   The server refuses them with the class as the error code, and so does each phone (section 4). The point of the
   wake spellings is that the wake mode treats them as unknown words (`exclude`), which would otherwise make them
   teachable: "lotes de fralda" stays TV talk.

### 2.6 Keeping the later "admin-created intents" phase cheap

Only four things are needed in v1:

1. `intent` is a text key resolved through one registry function (`phraseIntents.ts` / C# `VoicePhraseIntents`).
2. `slots` is a JSON object checked by a schema per intent.
3. The document has a `schema` number. The app sends the schema it reads (`?schema=1`), and the server keeps rendering
   schema 1 (registry intents only) for older apps once a schema 2 exists.
4. The phone ignores a document whose `schema` it does not know, and drops an entry whose intent it does not know.

Nothing else is built for that phase.

## 3. Data model, API, audit and versions

### 3.1 Tables (Lotties database, control plane; not `DataPlaneTables`, not in the BYO store, not in the backup)

| Table | Columns | Notes |
| --- | --- | --- |
| `voice_phrase_entries` (the draft) | `id` uuid, `language` text, `phrase` text, `phrase_key` text (normalized: lower case, no accents, `{amount}` -> `#`), `intent` text, `slots` jsonb, `trusted` bool, `created_at`, `updated_at`, `version` int (concurrency token and ETag, as `BoardItem.Version`) | unique (`language`, `phrase_key`). No user id here: who did what is in the change log. |
| `voice_phrase_versions` | `version` int PK (1, 2, 3 ...; version 0 is the built-in empty document, never stored), `schema` int, `document` text (the exact bytes served), `sha256` text, `entry_count` int, `published_at`, `published_by_user_id` uuid null, `republished_from` int null, `checks` jsonb (the gate report: API build, browser bundle id, counts, warnings) | append only; never updated |
| `voice_phrase_changes` (audit) | `id`, `at`, `actor_user_id` uuid null, `action` text (`add`, `edit`, `remove`, `trust`, `untrust`, `publish`, `republish`, `reset_draft`), `entry_id` null, `version` null, `before` jsonb null, `after` jsonb null | append only, the pattern of `board_item_events` |

EF Core code-first: configurations in `Persistence/Configurations/VoicePhraseConfigurations.cs`, migration
`dotnet ef migrations add AddVoicePhrases --context LottiesDbContext`. Postgres-only details are verified by the model
snapshot tests, as usual.

Account erasure: add `voice_phrase_versions.published_by_user_id` and `voice_phrase_changes.actor_user_id` as
`Rule.Clear` in `AccountErasureTests.Rules`, plus an `AnonymizeVoicePhrasesAsync` step in `EfAccountDataEraser` (the
same as `AnonymizeBoardAsync`, which nulls the id) and the fixture rows. The phrases stay, because they are global and
not the admin's data.

### 3.2 The document (schema 1)

```json
{
  "format": "lotties-voice-phrases",
  "schema": 1,
  "version": 7,
  "publishedAt": "2026-12-20T14:03:00Z",
  "languages": {
    "pt-BR": [
      { "id": "0b9c…", "phrase": "fralda de caca", "intent": "diaper", "slots": { "diaper": "dirty" }, "trusted": false },
      { "id": "5d1e…", "phrase": "mamá de {amount}", "intent": "bottle", "slots": { "content": null }, "trusted": false },
      { "id": "77aa…", "phrase": "quando foi a última mamá", "intent": "ask_last_feed", "slots": {}, "trusted": true }
    ],
    "en": []
  }
}
```

Limits, checked by the server and again by each phone:

- at most 200 entries per language, of which at most 4 have `{amount}`;
- the document at most 64 KiB (the phone refuses anything over 256 KiB unread);
- the grammar after expansion at most 20,000 phrases per language.

The ETag is `"voicephrases-{version}-{sha8}"`. With the feature off, or before any publish, the server answers the
empty version 0, so the phone has one code path.

### 3.3 Routes

All routes are under `/api/v1` and behind `VoicePhrases:Enabled` (off by default). Every route gets a row in
`EndpointRoleMatrixTests` (new `Access.VoicePhrasesAdmin`) and in `ConsentGateCoverageTests.Exempt`.

| Route | Access (matrix) | Consent gate | Does |
| --- | --- | --- | --- |
| `GET /voice-phrases?schema=1` | `SignedIn` | `AllowWithoutConsent(ReferenceReason)`, as `GET /age-norms` | The current version. `Cache-Control: private, max-age=3600`. `If-None-Match` gives 304. |
| `GET /voice-phrases/admin/me` | `VoicePhrasesAdmin` | exempt ("Global voice phrase administration, never baby data") | 200 or 403. The Hub entry shows only on 200, as `GET /board/me` works. |
| `GET /voice-phrases/admin/entries` | admin | exempt | The draft, with the difference from the current version. |
| `POST /voice-phrases/admin/entries` | admin | exempt | Adds an entry after the structural checks. Errors are 422 with codes. |
| `PUT /voice-phrases/admin/entries/{id:guid}` | admin | exempt | Edits an entry (`If-Match`, 409 when stale). |
| `DELETE /voice-phrases/admin/entries/{id:guid}` | admin | exempt | Removes an entry from the draft. Published versions keep it. |
| `POST /voice-phrases/admin/check` | admin | exempt | The server checks on the draft, without publishing. |
| `POST /voice-phrases/admin/publish` | admin | exempt | Body: `{ draftSha256, browserCheck: { bundle, ok, warnings } }`. Re-checks, then writes the next version (409 if the draft changed). |
| `GET /voice-phrases/admin/versions` and `/versions/{version:int}` | admin | exempt | History and the documents. |
| `POST /voice-phrases/admin/versions/{version:int}/republish` | admin | exempt | Rollback: the document of version N, checked again by today's server checks, becomes version max+1. Version 0 (empty) always passes: this is the "turn every phrase off" button. |
| `POST /voice-phrases/admin/draft/reset` | admin | exempt | Resets the draft to the current version. |
| `GET /voice-phrases/admin/changes` | admin | exempt | The audit list. |

Demo accounts carry no realm role, so the admin routes are closed to them. `DemoBlockedRoutes` needs no key, because
nothing here sends data out or invites anyone.

### 3.4 Role

A new realm role, `lotties-voice-admin` (decided, section 9), mapped by a transformation that knows a fixed list of realm
roles. Today `BoardRoleClaimsTransformation` drops everything else, so it is either generalized into
`RealmRoleClaimsTransformation` or gets a sibling. A policy `VoicePhrasesAdmin` checks it. API keys never get it.

### 3.5 Draft, publish, rollback, off

The draft is the `voice_phrase_entries` table. Publish:

1. Checks that the draft hash is the one the admin saw.
2. Runs the server checks (4.1).
3. Stores the browser check report: it is advisory, the server cannot verify it.
4. Serializes the document and writes the version row and a `publish` change in one transaction (`version` = max+1;
   the primary key stops two publishes racing).

Rollback is republish (3.3). Emergency off: republish version 0, or set `VoicePhrases:Enabled=false`, which serves
version 0 without any admin action. Phones apply the new version at their next revalidation, within an hour while
online (5.1).

### 3.6 As built (V4): the HTTP contract

Rules file additions (2026-12-08): every locked class has `except` (word sequences inside which its single words do not
count; today only pt-BR `person`: "leite da mae"), each language has `amountFollowers` (section 2.4), and the validator
requires the classes `person` and `measure` besides the four hard-refusal ones. Document encoding: the writer keeps Latin
letters (Basic Latin and Latin-1 Supplement, so every pt-BR accent) as UTF-8 instead of `\uXXXX` escapes, so 200
accented pt-BR entries fit the 64 KiB limit (before, a fully accented draft passed add and failed publish with
`limit_document`); the phone reads either form, and the ETag follows the bytes.

Code: `Domain/VoicePhrases` (entities, the structural checks ported from `phraseRules.ts`, pinned by
`voicePhraseVectors.json` linked into `Lotties.Domain.Tests`), `Application/VoicePhrases` (rules provider, document
writer, feed, admin service), `Infrastructure/Persistence` (configurations, converters, `EfVoicePhraseRepository`,
migration `AddVoicePhrases`), `Api/VoicePhrases` (endpoints, policy, flag guard) and
`Api/Authentication/RealmRoleClaimsTransformation` (replaces `BoardRoleClaimsTransformation`; knows the three board roles
and `lotties-voice-admin`, never applied to a board API key). `voice-phrase-rules.json` is embedded in
`Lotties.Application` and validated when the routes are mapped, so a broken file stops startup.

Public route, `GET /api/v1/voice-phrases?schema=1` (any signed-in person, consent-exempt): the document bytes of 3.2
(entries ordered by the rules' language order, then intent order, then phrase key; `slots` keys ordinal, a `null` slot
kept; `publishedAt` `yyyy-MM-ddTHH:mm:ssZ`), `ETag: "voicephrases-{version}-{sha8}"` (the first 8 hex of the
document's SHA-256), `Cache-Control: private, max-age=3600`, `If-None-Match` with the current tag gives 304. Off or never
published: `{"format":"lotties-voice-phrases","schema":1,"version":0,"publishedAt":null,"languages":{}}`. `schema`
missing means 1; any other value: 400 `voice_phrase_schema_unsupported` with `supportedSchemas: [1]`.

Admin routes, `/api/v1/voice-phrases/admin/*`: 404 when the flag is off (before authentication), 401 without a token,
403 without the realm role (exact, case-sensitive). Errors are ProblemDetails with `code` and the details below.

| Route | Request | Answer |
| --- | --- | --- |
| `GET /admin/me` | | `{ name, currentVersion }` |
| `GET /admin/entries` | | `{ draftSha256, currentVersion, entries: [entry], removed: [removed] }`, `Cache-Control: no-store`. `entry` = `{ id, language, phrase, intent, slots, trusted, version, createdAt, updatedAt, state }`, `state` `new` (not in the current version), `changed` or `published`; `removed` = the current version's entries no longer in the draft (`{ id, language, phrase, intent, slots, trusted }`) |
| `POST /admin/entries` | `{ language, phrase, intent, slots, trusted }` (`trusted` optional, false) | 201, the entry, `ETag: "{version}"`. A trusted entry must already be published saying the same (`not_published`) |
| `PUT /admin/entries/{id}` | same body (`language` cannot change: 400); `If-Match: "{version}"` optional | 200, the entry and its new `ETag`; stale tag 409 `voice_phrase_entry_version_mismatch` (`currentVersion`); no change answers the entry as is |
| `DELETE /admin/entries/{id}` | `If-Match` optional | 204 |
| `POST /admin/check` | | `{ ok, draftSha256, entryCount, documentBytes, problems: [{ entryId, language, problem, conflictsWith }], counts: [{ language, entries, amountEntries, grammarPhrases }] }` |
| `POST /admin/publish` | `{ draftSha256, browserCheck? { bundle, ok, warnings } }` (bundle 1-128 chars, at most 200 warnings of 500) | 201, `Location` of the version, the version summary |
| `GET /admin/versions` | | newest first: `[{ version, schema, sha256, etag, entryCount, publishedAt, publishedBy, republishedFrom }]` |
| `GET /admin/versions/{version}` | | the summary plus `checks { server { rulesSha256, apiBuild, counts, documentBytes }, browser { bundle, ok, warnings } \| null }` and `document` (the JSON); version 0 is not stored: 404 |
| `POST /admin/versions/{version}/republish` | | 201, the new version (`republishedFrom` = N); 0 always passes; today's checks apply (422) |
| `POST /admin/draft/reset` | | the draft answer, back to the current version |
| `GET /admin/changes?limit=50&before=` | `limit` 1-200, `before` an instant (page by the last `at`) | newest first: `[{ id, at, actor, action, entryId, version, before, after }]`, `action` `add`, `edit`, `trust`, `untrust`, `remove`, `publish`, `republish`, `reset_draft` |

Errors: `voice_phrase_invalid` 422 (`problem`, `conflictsWith`: the codes of `phraseRules.ts` plus `not_published`),
`voice_phrase_check_failed` 422 (`problems` as in check), `voice_phrase_draft_changed` 409 (`draftSha256`, the current
hash), `voice_phrase_entry_not_found` and `voice_phrase_version_not_found` 404, `concurrent_modification` 409 (two
writers at once), `validation_failed` 400 (missing or too long fields, a bad `If-Match`, `limit` out of range). The
draft hash is the SHA-256 of the draft written as a document with version 0. `publishedBy` and `actor` are display
names (null after the person's account was deleted); no user id is returned.

## 4. Validation: where the checks run

### 4.1 The checks

| | Check | Where it can run |
| --- | --- | --- |
| S1 | Language, intent in the registry, slots match the intent's schema | C# and TS |
| S2 | The phrase rule (2.2) and the `{amount}` rules | C# and TS |
| S3 | No locked word (2.5 point 6) | C#, from an exported list; TS, from the live lexicon |
| S4 | No duplicate `phrase_key` in a language, and no two `{amount}` phrases that can match the same words | C# and TS |
| S5 | Adversarial corpus: the phrase key, with `#` for the slot, is not the key of any corpus sentence, either as said or after any wake form | C#, from exported keys; TS |
| S6 | Limits (3.2) | C# and TS |
| P1 | Rule T: the phrase's own reading (strict, tap, and wake after each wake form) is teachable, and a v0 command must be the same command | TS only (the parser) |
| P2 | With the list applied: every vector file (`wakeCommandVectors.json`, `tapEnglishVectors.json`, `tapReviewVectors.json`, `wakeEnglishVectors.json`, `handsFreeCommandVectors.json`) gives the same result, and the whole corpus through `understandWake` and the tap pipeline plans no write | TS only |
| W | Words the speech model lacks (a warning, not a block) | the browser, from the model's word list (5.4) |

The exported data is `code/api/data/voice-phrase-rules.json`: locked words by class (normalized), corpus keys per
language after the wake forms are stripped, unit and number words, intents and slot schemas, and limits. It is
generated from the TypeScript sources by a test, the same pattern as `commandGrammar.json` (regenerate with
`WRITE_VOICE_PHRASE_RULES=1 npx vitest run src/voice/phrases/phraseRules.test.ts`), and the test fails when the
committed file differs. The API embeds the file, checks it at startup as it does `age-norms.json`, and serves nothing
from it. Normalization in C# (lower case, NFD with the marks removed, split on spaces, `{amount}` -> `#`) is pinned by
shared vectors (`voicePhraseVectors.json`, read by both test suites, like `unitsVectors.json`). Phrases are letters
only, so the TypeScript-only steps (English contractions, clock times) never apply to them.

As built (V3): the reference of the server's checks is `voice/phrases/phraseRules.ts` (`serverEntryProblem`,
`serverDuplicate`, `serverKey`), written against the exported data only, so the C# port follows it line by line; the
vectors (`code/web/src/voice/phrases/voicePhraseVectors.json`: `keys`, `entries` with the first problem or null, and
`duplicates`) are generated from it, and a test checks it against the phone's own S1-S3, S4 and S5. The server's S5
compares the phrase's key (a unit right after `#` dropped) with `corpusKeys`, the keys of the corpus sentences
normalized as the parsers normalize them (numbers, digits or words, as `#`); the phone compares tokens, so each refuses
some phrases the other lets through (the tokenizer's joins such as "acabou de dormir" -> "dormiu" are the phone's only).
Every corpus sentence typed as a phrase that the phone refuses as corpus, the server refuses as corpus too (pinned).
The file changes whenever a lexicon, a corpus, the wake data or the command grammar changes: regenerate it then.

### 4.2 Who enforces what

| Place | Runs | Stops |
| --- | --- | --- |
| API (`publish`, `republish`, entry writes) | S1-S6 | A phrase with a locked word, a corpus sentence, a duplicate or a size problem never becomes a version. |
| Admin's browser (the admin screen, at publish) | S1-S6, P1, P2, W | Shows every problem. Publish is disabled while P1 or P2 fails, and the report is stored with the version. This is advisory only: the server cannot prove the check ran. |
| Every phone, before using an entry (`applyPhrases`, the same code as the browser) | document shape and `schema`; S1-S4 and S6 per entry; P1 per entry with **its own parser**; S5 against corpus keys built into the app | An entry that fails is dropped, and only that entry. A document that fails the shape or schema check is ignored as a whole, and the phone keeps its last good copy or none. The medicine, negation, delete and undo refusals run before any phrase whatever arrives. |

To be clear about the limits: without a JavaScript engine in the API, the server cannot run P1 or P2. A forged publish
request from an admin account, a direct database edit, or a parser change after publishing could all put an entry
into a version that the newest parser would refuse. What still holds is that **no phone acts on such an entry**,
because each phone re-runs P1 and S1-S6 with the parser it ships, at about 3 parses per entry, once per version per
app build. P2 adds nothing on the phone: rule T makes P2 true by construction. It stays in the browser and in CI as a
check of that claim. Running the built core bundle (`npm run build:wake-core`) inside the API with Jint would move P1
and P2 to the server. That is Q3; it is not recommended for v1.

## 5. Delivery

### 5.1 Server to the app cache (all phone apps)

- `voice/phrases/phraseCache.ts` uses a new Dexie table `voicePhrases` (key `'current'`, in a new database version).
  It revalidates at most hourly and at the start of a wake session, with `If-None-Match`, only in the phone builds
  where hands-free exists. The web app does not fetch it.
- Offline, the stored copy keeps serving. With no copy, the built-in parser only.
- A failed request, a bad document or an unknown `schema` keeps the last good copy.
- The applied result (`applyPhrases(document, locale)`: entries kept, dropped entries with codes) is memoized per
  version and per app build.

### 5.2 Android (the live page decides, `HandsFreeWakeHost`)

- **Parsing.** The page passes the applied phrases into `understandWake` and tap and speak's `understand`
  (`handsFreeRules.ts`). The version captured at session start is used for the whole session, so grammar and parser
  agree.
- **Grammar.** `WakeCommandGrammar` (`commandGrammar.ts`, `platform/wakeWordTypes.ts`) gains an optional
  `extra: { phrasesVersion, phrases }` with the expanded phrase list. The base `version` and `phrases` stay as
  committed, so the CI vocabulary check and `checkStart` still compare the committed grammar.
- **Native.** `CommandGrammar.from` (`code/mobile/android/wake/.../WakeData.kt:273`, `WakeWire.kt:84`) reads `extra`.
  `LottiesWakeService.prepare` checks the base words exactly as today (fail closed), checks the extra phrases with
  `missingWords` and **drops** each extra phrase with a missing word, then builds the Vosk recogniser from base plus
  kept extras. The status gets `extraDropped` (a count).
- **System recogniser.** Android 13+ on-device has no grammar. Phrases work there if it writes the words as spelled.

### 5.3 iPhone, locked (JavaScriptCore core)

- **Snapshot.** The page writes the applied phrases into the snapshot file as a new optional member
  `phrases: { version, bundle, entries }` (`handsFree/wakeSnapshot.ts`, `wakeQueue.ts` `wakeSnapshotOf`). It holds the
  kept entries only, plus the page's core bundle id. The snapshot is rewritten on every change and when the page hides,
  is per account, and is deleted at opt-out, sign-out and account switch.
- **`decide`** reads `snapshot.phrases`. When `bundle` equals its own build (`version().bundle`), it re-runs only the
  cheap checks (S1-S4, S6) to stay inside the 2 s limit of `WakeCoreHost`. When the bundle differs, or a check fails,
  it ignores the phrases and uses the built-in parser.
- **`wakeData`** gets an optional input `phrases` (the same member) and returns `commandGrammar.extra`. Native passes
  the snapshot's member at session start. `wakeWordIos.ts` `checkStart` accepts `extra` and compares
  `extra.phrasesVersion` with the snapshot's.
- **Swift.** `CoreCalls.swift` parses `extra`. `WakeService` checks base words as today (fail closed) and drops extra
  phrases with a missing word (`GrammarWords.of` plus the find-word check), the same way as Android.
- **Changes during a session.** The grammar changes at the next start. Parsing follows the snapshot, so a phrase
  published during a session can be read but not yet heard. That is harmless.

### 5.4 Grammar and the model vocabulary

- Each kept entry adds its phrase to `extra.phrases`, or about 1,550 spelled amounts for an `{amount}` phrase (2.4).
- More grammar phrases make Vosk more likely to map TV talk onto them. The `added_phrase` tier and the wake word in
  front limit the harm. After a big change, the owner runs the listen-only soak (design 51 section 6.4) before
  marking phrases trusted. The compile time of about 8,000 phrases on a phone is UNVERIFIED (what V7 could measure: 5.8).
- The admin's vocabulary warning (W) needs each pinned model's word list. The web Dockerfile's `wake-model` stage
  already downloads and verifies both models (`scripts/fetch-wake-model.mjs`). V8 (done) writes each model's word
  list next to its zip, at image build time only, from the verified bytes (`scripts/wake-model-words.mjs`); nothing
  derived from the models goes into git. The admin page fetches it lazily. Where no model is hosted (dev, or an image
  built without `WAKE_MODEL=true`), the file is a 404 and the screen says "vocabulary not checked".
  - **URL path.** `/models/wake/<name>-<first 12 hex of the pin's sha256>.words.txt`, the zip's path
    (`wakeModelPath`) with `.zip` replaced by `.words.txt`; `<name>` and `sha256` come from the language's pin
    (`wakeModel.json`, `wakeModel.en.json`). For example `/models/wake/vosk-model-small-pt-0.3-<sha12>.words.txt`.
    Served by the nginx `/models/` block (404 when absent, never the app shell), `text/plain`, cached immutable like
    the zip (a new pin is a new path).
  - **Format.** UTF-8 text, one word per line, unique, sorted by code point, ending with a newline. Kaldi non-words
    (`<eps>`, `<s>`, `</s>`, `#0` and other `#` symbols) are left out; `[unk]` stays when the model has it. Compare
    words exactly as the grammar spells them (lower case, NFC as in the phrase rule).
  - **Where the words come from.** Vosk (what `wake-model-check.py` calls through `vosk_model_find_word`) looks words up
    in its word symbol table: `graph/words.txt` when the model has one, else the output symbols of the graph FST
    (`HCLG.fst`, or `Gr.fst` in a lookahead model). The extractor reads the same sources in that order (also at the
    model folder root, as in older models) and fails the image build when none yields a word.
  - UNVERIFIED: which of those files each pinned model actually holds (nothing was downloaded to check), and that the
    extracted list equals what `vosk_model_find_word` accepts. Recommended: have `wake-model-check.yml` run the
    extractor on the zip it downloads and compare a sample of words with `vosk_model_find_word`.

### 5.5 Old apps and failures

| Case | What happens |
| --- | --- |
| App build without this feature | It never fetches the list and behaves as today. Page and native ship in the same build, so there is no mixed install. |
| A newer `schema` | Ignored. The app asks for `?schema=1`, so the server can keep serving it. |
| Unknown intent or slot value in an entry | That entry is dropped. |
| Document too big, unreadable, or wrong `format` | Ignored, and the last good copy is kept. |
| Server off (`VoicePhrases:Enabled=false`) | Version 0 (empty): built-in only. |
| No copy yet, or offline | Built-in only. The phrase list never blocks hands-free or the wake mode. |
| Extra phrase with a missing word | Dropped from that phone's grammar and counted. The base grammar still fails closed as today. |
| Corrupt snapshot member on the iPhone | Ignored by `decide`, built-in only. It is never `bad_input` for the whole call. |

Diagnostics: the iPhone wake report (design 51 section 17.11) and the Android report add the phrase version and the
kept and dropped counts. They hold no words.

### 5.6 As built (V5): the page side

- Cache: `voice/phrases/phraseCache.ts`, Dexie version 11 table `voicePhrases` (one row `current`: `etag`, the
  `document` as it passed the shape check and is checked again on every read, `fetchedAt`, `checkedAt`). The answer is
  read as a file and refused unread over 256 KiB. Only the phone apps of a build with `VITE_VOICE_LAB` fetch it (tap and
  speak's hook `useVoicePhrases`), and the wake host (builds with `VITE_WAKE_WORD`). Sign-out deletes the account's
  store with it; another account has its own store. An applied list with no kept entry is passed to the parsers as no
  list at all (`usablePhrases`), so version 0 and a list this build drops entirely read exactly as before.
- Wake mode, Android: `WakeController.start` asks the server (at most 2 s, then the copy serves), applies the list for
  the session language, sends `commandGrammar` with `extra` and hands the same list to the host for that session id
  (`WakeHost.setSessionPhrases`). A session the page did not start (the app reopened) reads the cached list once. The
  guided test's would-be outcomes (`wakeMeasure.ts`) still use the built-in parser. iPhone: 5.8 (V7).
- The `extra` contract (`platform/wakeWordTypes.ts`, `handsFree/commandGrammar.ts`):
  `commandGrammar.extra?: { phrasesVersion: number; phrases: string[] }`, absent when the phone kept no phrase.
  `phrasesVersion` is the document's version (a positive integer). `phrases`: non-empty, the grammar's phrase rule
  (lower-case words, single spaces, NFC), no `[unk]`, no duplicate, none already in `phrases`, and
  `phrases.length + extra.phrases.length <= 20,000` (`commandGrammarProblems` checks all of it). An `{amount}` phrase is
  expanded with `spokenAmounts`: with no fixed unit every amount 1-500 bare, with "ml" and with "mililitros" /
  "milliliters", plus 1-16 ounces (1,516 phrases); after a fixed ml unit 1-500 bare; after a fixed ounce unit 1-16 (pt-BR
  "uma", "duas"); after a litre unit none. Native keeps the base check fail-closed, drops each extra phrase with a word
  its model lacks, and reports the count as `WakeStatus.extraDropped` (optional number; the page reads it with
  `readStatus` and prints it in the report).
- Report: `voice phrases version N, kept K, dropped D` (the session's list) and `voice phrase grammar extras dropped by
  the model N` (from the status), counts only.

### 5.7 As built (V6): Android native

- Read: `CommandGrammar.from` (`WakeData.kt`) reads `extra` through `GrammarExtra.from`. Anything outside the contract of
  5.6 (`phrasesVersion` not a positive integer, `phrases` empty or not all strings, a phrase outside the language's
  phrase rule, `[unk]`, a duplicate, one already in `phrases`, or more than 20,000 phrases in all) makes the whole
  `extra` null. The start is never refused for it, and the base grammar is used as before.
- Check: `CommandGrammar.words()` stays the base words only, and `LottiesWakeService.prepare` checks them with the wake
  words exactly as before (a missing word: `model_problem`). Then, on Vosk only, it looks up `extraWords()` in the model
  and `keepExtra` drops each extra phrase with a word the model lacks or cannot check (when nothing is checkable, every
  extra phrase is dropped). The recogniser compiles `phrases` plus the kept extras.
- Status: `WakeWire.status` sends `extraDropped` (a count, never the words) only when the session runs on Vosk with an
  `extra`; otherwise (no extra, system recogniser, before prepare) the member is absent.
- Tests: `WakeDataTest` (reading, every malformed case, the 20,000 limit, the drop and the fail-closed base) and
  `WakeWireTest` (start options with a good and a bad `extra`, the status member). They run in CI
  (`android-compile-check.yml`, `testDebugUnitTest`); there is no Android SDK on the dev machine, so they were not run
  there. UNVERIFIED on a phone: a session with extras on a real model.

### 5.8 As built (V7): the locked iPhone

- **Snapshot.** `phrases: { version, bundle, entries }` (`handsFree/wakeQueue.ts` `WakeSnapshotPhrases`), `entries` per
  wake language (`{ "pt-BR": [...], "en": [...] }`, a language with no kept entry left out) holding the kept entries as
  the document has them (`id`, `phrase`, `intent`, `slots`, `trusted`). `snapshotPhrasesFrom` keeps only the newest
  version of the lists read (an older list, read while the copy changed, is left out) and returns null when nothing was
  kept, so the snapshot is then byte for byte the one without the feature. Never written into a blocked snapshot.
  `wakeSnapshotOf` reads the member strictly (`snapshotPhrasesOf`); a broken one is left out and the snapshot still
  reads (never `no_snapshot`, never `bad_input`).
- **Bundle.** The page and the core name the same build: `build-info.ts` `wakeCoreBundleId` (`LOTTIES_WAKE_CORE_ID`, else
  `git rev-parse --short=12`, else `dev`) defines `__LOTTIES_WAKE_CORE_BUNDLE__` in both `vite.config.ts` and
  `vite.wake-core.config.ts`; `wakeWord/core/coreBundle.ts` reads it (vitest runs with the app's define, so the bundle
  test checks that the page's id is the built core's). The wake variant builds both from one checkout in `ios-wake.yml`.
  A different id (an env override on one build only) makes the core ignore the phrases: the built-in parser reads.
- **Core.** `phrasesFor`: own bundle only, then `applyPhrases(..., { checks: 'cheap' })` (S1-S4, S6) on the session
  language's entries; nothing kept is no list. `decide` passes the list to `understandWake` and `addedPhrase` to
  `wakeTier`; `confirm` re-plans `pending.command` and needs nothing new. `wakeData` takes an optional `phrases` (the
  snapshot's member) and answers `withPhraseGrammar(committed, list)`; anything else gives exactly the committed answer.
  `selfCheck` is unchanged (a phrase case there would stop the whole mode on a phrase bug).
- **Page.** The iOS queue host reads both languages' lists at every snapshot write (`phrases` option). A start reads the
  session language with a refresh, then writes the snapshot with the same member and builds `extra` from the same list,
  so `checkStart` (`platform/wakeWordIos.ts`) can require `extra.phrasesVersion` to be the version of the snapshot this
  page last wrote for the account (`invalid` otherwise, or an empty `extra`). A list published during a session is parsed
  at the next snapshot write and heard from the next start (5.3).
- **Native.** `WakeService.start` reads the account's snapshot (file queue, after the page's write) and sends its
  `phrases` member to `wakeData` (`CoreCalls.wakeDataInput(_:snapshot:)`, only a member that is one JSON value).
  `CoreWakeData` reads `commandGrammar.extra` leniently (`GrammarExtras.read`: a bad `extra` is no extra; `[unk]`,
  repeats and committed phrases left out). `VoskStages.load` checks the committed words fail closed as before, then keeps
  each extra phrase only when the model has all its words (`GrammarExtras.keep`, each word asked once) and compiles base
  plus kept extras; the status carries `extraDropped` only for a session that had an extra. The page's own `extra` in
  the start options is ignored by native (it uses the core's grammar), as the base grammar already was.
- **Queue and drain.** A queued entry holds the parsed command, never the phrase. A phrase removed, changed or untrusted
  before the drain (or before the "sim") changes nothing: `confirm` and the drain plan the stored command, the `told`
  fingerprint still guards what was said, and an entry read through an untrusted phrase is tier B with `added_phrase` in
  `asked`, so it is never written without its "sim". This is the Android behaviour too (the page writes at once). Decided
  here: no phrase version in the entry, no drain verdict for "phrase gone" (the person heard and confirmed that command).
- **Measured** (`wakeCore.bundle.test.ts`, `[V7 measure]`, node `vm` on a PC, a fresh context per run; indicative only):
  200 pt-BR entries of which 4 `{amount}` phrases: `wakeData` about 10-18 ms (1-2 ms without phrases), the first
  `decide` 6-16 ms, the next 4-10 ms; grammar 1,690 committed + 6,257 extra = 7,947 phrases, about 336 KB of JSON; the
  core bundle grew from 310 KB to about 380 KB of text (the phrase modules and the corpora it imports).
  **Not measured here** (no Mac or phone): JavaScriptCore on the phone, Vosk's compile time and memory for the 7,947-phrase
  grammar (`vosk_recognizer_new_grm`), and any change in false wakes or command accuracy with it (the listen-only soak
  of design 51 section 6.4). The Swift changes have not compiled (Swift tests in `GrammarExtrasTests.swift`, run by
  `ios-wake.yml`).

## 6. The admin screen

Placement and states only; the visual design is left to the orchestrator and the owner.

- **Route.** `/admin/voice-phrases`, in its own frame outside the parents' shell like `/board` (`board/BoardPage.tsx`):
  online only, never in the native app. The Hub entry appears only when `GET /voice-phrases/admin/me` answers 200.
- **Strings.** `locales/en/voicePhrasesAdmin.json` and `locales/pt-BR/voicePhrasesAdmin.json`. Intent names come from
  the existing `voiceCommands` action texts where they fit.
- **List.** Per language (pt-BR and English catalogs), grouped by intent. Each entry shows its state: new in the
  draft, changed, published, or trusted.
- **Screen language (owner decision 2026-12-08).** One language switch above the tabs picks the phrases of the list,
  the built-in list and the try box, and the language the whole screen is shown in (texts, dialogs and menus, MUI's own
  strings, dates and numbers, `lang`), overriding the user's language preference on this screen only. It opens on the
  app's current language. The screen has its own i18next instance (`voicePhrasesAdmin/screenLanguage.tsx`); the app's
  language, its stored preference and `<html lang>` never change, and the Hub entry stays in the app's language.
- **Built-in list (read only, 2026-12-08).** Below the admin's phrases, the built-in phrases of the language, grouped
  by intent and fixed values, collapsed, with no edit, remove or trust control; each group's "Add a phrase" opens the
  dialog with that intent and values chosen, and one accent-insensitive search filters both lists. Computed in the
  browser (`voicePhrasesAdmin/builtInPhrases.ts`) from the wake command grammar (`commandGrammarPhrases`), each phrase
  read by `tryPhrase` and kept only when it gives a `PHRASE_INTENTS` command; bottle amounts collapse to one
  `{amount}` form. Never sent, stored or published; `builtInPhrases.test.ts` reads every shown phrase with the parser.
- **Add or edit.** Phrase, intent, the intent's slot choices, and a "trusted" switch that is enabled only for
  published entries. Editing what a trusted entry says (its phrase, command or values) saves it untrusted, and the
  screen says so: trust belongs to the published words (the API answers `not_published` otherwise). An optional "variants" box adds one entry per line with the same intent and slots. Server errors
  are shown by class (for example "contains a medicine word", "is a TV sentence of the test list", "already
  understood as Diaper, wet").
- **Try this phrase.** A text box plus mode (after the wake word / tap and speak) and units. It runs
  `parseWakeAlternatives` or the tap reading in the browser, on the draft after `applyPhrases`, with a synthetic empty
  context and no baby data. It shows:
  - the command and its values in words, and whether it came from the built-in parser or which phrase;
  - whether it would write, ask "sim" (with the reasons in words) or refuse (with the reason in words);
  - each word the pinned model lacks.

  The text is never sent, stored or logged. It cannot show what a real log would change (that needs a baby's
  entries); the screen says so.
- **Publish.** A summary of the differences, the browser check (P1, P2, S, W) and the server check. Publish is
  disabled while a blocking problem remains. The screen states that the phrases go to every family's phone and are
  listed in every user's Voice commands page.
- **History.** Versions with "republish this version" and "turn all phrases off" (republish version 0), plus the
  audit list.
- **Testing on a real phone.** After publishing, the owner tests on his own phone: the Android guided test, and
  "Check by entry" (design 51 section 17.10), which gains a `phrase` flag per row so his report shows how added phrases
  did.

Voice commands guide (CLAUDE.md rule): the in-app page (`assistants/VoiceCommandsPage`, `voiceCommands.ts` `wake` and
`handsFree` tabs) adds an "Also understood" list per command from the applied phrases, marked "added by Lotties", with
untrusted ones noted as "asks first". `docs/VOICE-COMMANDS.md` says that phrases can be added between releases and
where to see them. No phrase goes into the static catalog, so `voiceCommands.test.ts` keeps checking only the code's
commands.

## 7. Privacy, abuse, failures, tests

**Privacy.** The list holds no family data, and it must stay that way:

- **Admins.** A phrase must never hold a baby's or a person's name, a family's private word that identifies them, a
  place, a medicine or a health detail. Phrases are public to every user (they appear in the Voice commands page), and
  the screen says so next to the box. The server refuses medicine words; names cannot be detected automatically.
- **Requests.** Fetching the list sends nothing but the ordinary signed-in request. The try box never leaves the
  browser.
- **Policy.**
  - `privacy.en.ts` and `privacy.pt-BR.ts` (hands-free section): the app downloads from our server the list of extra
    phrases Lotties publishes for everyone; the iPhone snapshot file also holds that list; and "some commands ... only
    after you say yes" adds "a phrase Lotties added recently".
  - `legal/dataFlows.ts` and design 33 get the same.
  - The admin's id in the audit is staff data, handled as the board's is.
  - Recommended: a **minor** version in `consentVersions.json` and `ConsentVersions`, since there is no new personal
    data and no third party.

**Abuse and failure.**

| Case | Bound |
| --- | --- |
| Stolen admin account | Only existing intents, never undo or medicine; exact phrases with no locked word; untrusted phrases ask "sim" (and everyone asks by default); the phone re-checks; the audit, republish and turn-off. Recommended: Keycloak OTP required for the role's holder (Q1). |
| A phrase too general ("pronto", "acabou", "boa noite") | Rule T or the locked words refuse it (`bare_stop`; "noite" is a report word). |
| A past-tense phrase heard as a question ("ela nanou?") | `may_be_question` knows only built-in verbs. Untrusted phrases always ask, and the trust switch warns that a past-tense phrase can be a question. |
| Look-alike or invisible characters | The phrase rule allows letters of the language's alphabet and single spaces only, in NFC. |
| Grammar growth and false wakes | Limits (3.2), the soak before trust, and turn-off. |
| Phones on different app builds disagree on an entry | Each phone decides with its own parser. The admin screen shows only the current build's view, and says so. |

**Tests.**

- TS:
  - `phraseMatch` and `phraseGate` vectors, including every locked class, rule T, and the `{amount}` cases (units, US,
    out of range, small/large/disagree);
  - `wakeParser` and `tapParser` with phrases: exact match only, n-best vetoes still win, pooling ignores phrases, `?`
    on a write phrase refuses;
  - the full corpus and every vector file under a hostile synthetic list (a phrase for every corpus sentence that
    rule T allows: nothing writes);
  - `wakeRules` `added_phrase` and the `TAP_TIER_B` entry;
  - `wakeQueue` `asked`, `wakeSnapshot` member, and the core `decide` and `wakeData` with good, foreign-bundle and
    corrupt members (`wakeCore.test.ts`, `wakeCore.bundle.test.ts`);
  - `phraseRules` export equality, and the cache's ETag, offline and bad-document cases.
- C#:
  - structural checks against `voicePhraseVectors.json`;
  - the rules file validated at startup;
  - endpoints (404 when off, ETag and 304, the empty version 0, 403 without the role, draft, publish, 409 on a stale
    draft, republish, version 0 always allowed);
  - the role matrix, consent coverage and erasure rows, and the model snapshot.
- Kotlin and Swift: extra phrases with a missing word are dropped while base words still fail closed; `extra` is read.
  Android JVM tests, and Swift `swift test` in `ios-wake.yml`.

## 8. Implementation plan

| # | Task | Tier | Depends on | Verify |
| --- | --- | --- | --- | --- |
| V1 | Pure TS `voice/phrases/`: format, intents registry and slot schemas, normalization, match (fixed and `{amount}`), `applyPhrases` (S1-S6, P1), teachable list pinned by tests | careful | none | `npm --prefix code/web run test`, lint |
| V2 | Parser integration: `wakeParser.ts` `commandReading`, `tapParser.ts` `tapReadingOf`, `wakeRules.ts` (`added_phrase`, `understandWake` signal), `tapRules.ts`, `handsFreeRules.ts` `understand`, `wakeQueue.ts`; corpus and vectors under a hostile list | careful | V1 | web tests |
| V3 | Export `code/api/data/voice-phrase-rules.json` plus `voicePhraseVectors.json` (equality test) | light | V1 | web tests |
| V4 | API: Domain entities and structural validator, rules provider (embedded, startup check), EF configs and migration, service (draft, publish, republish, reset, audit), endpoints, realm role and claims mapping, policy, flag; matrix, consent, erasure rows and eraser step | heavy | V3, Q1 answered | `dotnet build` / `dotnet test code/api/Lotties.sln` |
| V5 | Web cache (Dexie version, `phraseCache.ts`, hook), wiring into the Android page host and tap and speak, `extra` grammar (TS contract), report counts | medium | V2, V4 contract | web tests and build |
| V6 | Android native: `CommandGrammar` `extra`, drop extras with missing words, status count | medium | V5 | Android JVM tests, `android-compile-check.yml` |
| V7 | iPhone: snapshot member, core `decide` and `wakeData` inputs, `checkStart`, Swift `extra` parse and drop; measure grammar compile time with about 8,000 phrases | careful | V5 | core tests, `ios-wake.yml` (Swift is checked only in CI) |
| V8 | Model word lists in the `wake-model` Docker stage (find the file in each model first) | light | none | read the Dockerfile and nginx by eye (no Docker here); `wake-model-check.yml` |
| V9 | Admin screen, Hub entry, try box, vocabulary warnings, en and pt-BR strings | medium | V4, V2, V8 | web tests; the owner on the deployed site |
| V10 | Voice commands page "Also understood", `VOICE-COMMANDS.md`, privacy (en, pt-BR, `dataFlows.ts`, design 33, minor consent version on both sides), design 51 and 49b cross-references, filemap | light | V5, V7 | web tests (`dataFlows`, `PrivacyPage`, consent version tests); `dotnet test` |

Order: V1 -> V2 -> V3 (V8 in parallel) -> V4 -> V5 -> V6 and V7 in parallel -> V9 -> V10. No showcase update: the
admin screen is not for visitors. Rough size: 4,500 to 6,000 lines including tests, mostly in V1, V2, V4 and V9.
Migration deploy: take the usual backup before the first deploy (it adds tables).

## 9. Open questions for the owner

1. **Which role edits the phrases?** Decided by the owner (2026-12-07): a new realm role `lotties-voice-admin`,
   created when needed, next to the `lotties-board-admin` the owner already holds (realm `lotties.app`). It does not
   exist yet; create and assign it when the routes are deployed, with OTP required.
2. **Does tap and speak use the phrases too?**
   - Recommendation: yes, for questions and trusted phrases.
   - Untrusted phrases that write are refused there, because tap and speak has no "sim" (`TAP_TIER_B`).
   - The alternative is the wake mode only, which is simpler but means a phrase works in one mode and not the other.
3. **Should the API run the TypeScript core to check every publish fully (Jint plus the core bundle)?**
   - Recommendation: no, not in v1.
   - With exact phrases, the server's C# checks (locked words, corpus, limits) plus each phone's own check already keep
     a bad entry from acting.
   - Jint would add a JavaScript engine to the API to close only the "forged request or direct database edit" gap.
     Revisit if anyone other than you ever gets the role.

## 10. Unverified

- The teachable reasons in 2.5 (to be pinned by V1 over real phrases).
- The word-list file inside each Vosk model (V8 reads `graph/words.txt`, else the `HCLG.fst`/`Gr.fst` output symbols,
  as Vosk does; which one each pinned model has, and the image build itself, are not yet run; section 5.4).
- The Vosk compile time and memory with about 8,000 phrases on the phones (V7 measured the core's side only, 5.8), and
  every Swift change of V7 (never compiled).
- Whether the system recognisers write family words ("mamá", "caca") as the admin spells them.
- Whether `CommandGrammar.from` (Android) and `CoreCalls.swift` tolerate an unknown member today. This does not matter
  for mixed versions, since page and native ship together, but it does matter for tests.
