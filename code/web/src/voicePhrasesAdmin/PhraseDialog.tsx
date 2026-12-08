import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  FormHelperText,
  MenuItem,
  Stack,
  Switch,
  TextField,
} from '@mui/material';
import { useApiClient } from '../api/ApiClientContext';
import { ApiError } from '../api/ApiError';
import { PHRASE_INTENTS, phraseIntentOf, type PhraseIntent } from '../voice/phrases/phraseIntents';
import { adminErrorText, intentText, slotLabel, slotValueText } from './phraseTexts';
import { useScreenLanguage } from './screenLanguageContext';
import { useVoicePhrasesRefresh } from './voicePhrasesQueries';
import {
  addEntry,
  changeEntry,
  type DraftEntry,
  type PhraseLanguage,
  type Slots,
} from './voicePhrasesApi';

const INTENTS = Object.keys(PHRASE_INTENTS) as PhraseIntent[];

/** Each slot of the intent at its first choice (the "not said" one where there is one). */
function defaultSlots(intent: PhraseIntent): Slots {
  return Object.fromEntries(
    Object.entries(PHRASE_INTENTS[intent].slots).map(([name, choices]) => [name, choices[0]]),
  );
}

/** The entry's slots when editing a known intent, else the preset's over the intent's defaults. */
function initialSlots(
  entry: DraftEntry | null,
  preset: { slots: Slots } | undefined,
  intent: PhraseIntent,
): Slots {
  if (entry) return phraseIntentOf(entry.intent) ? entry.slots : defaultSlots(intent);
  return { ...defaultSlots(intent), ...preset?.slots };
}

/** Spaces as the phrase rule wants them: single, none at the ends (the checks refuse everything else). */
const tidy = (text: string) => text.normalize('NFC').trim().replace(/\s+/g, ' ');

/** Whether the edit changes what the entry says (its phrase, command or fixed values), trust aside. */
function saysSomethingElse(entry: DraftEntry, phrase: string, intent: string, slots: Slots) {
  const names = new Set([...Object.keys(entry.slots), ...Object.keys(slots)]);
  return (
    entry.phrase !== phrase ||
    entry.intent !== intent ||
    [...names].some((name) => (entry.slots[name] ?? null) !== (slots[name] ?? null)) ||
    Object.keys(entry.slots).length !== Object.keys(slots).length
  );
}

/** The slot's choices travel as text in the select: `''` is null. */
const choiceValue = (value: string | null) => value ?? '';

interface Props {
  language: PhraseLanguage;
  /** The entry to edit, or null to add. */
  entry: DraftEntry | null;
  /** When adding: the command and fixed values to start with (a built-in group's "Add a phrase"). */
  preset?: { intent: PhraseIntent; slots: Slots };
  onClose: () => void;
  onSaved: (announcement: string) => void;
  /** The entry changed or went meanwhile (409, 404): the dialog closes and the list shows why. */
  onStale: (message: string) => void;
}

/**
 * Add or edit a phrase: the phrase, the command and its fixed values, "trusted" (only for a published entry), and,
 * when adding, variants (one more entry per line with the same command). Errors from the server are shown by class.
 */
export function PhraseDialog({ language, entry, preset, onClose, onSaved, onStale }: Props) {
  const { t } = useTranslation();
  const { language: shownIn } = useScreenLanguage();
  const api = useApiClient();
  const refresh = useVoicePhrasesRefresh();
  const initialIntent = (entry ? phraseIntentOf(entry.intent) : preset?.intent) ?? 'diaper';
  const [phrase, setPhrase] = useState(entry?.phrase ?? '');
  const [intent, setIntent] = useState<PhraseIntent>(initialIntent);
  const [slots, setSlots] = useState<Slots>(() => initialSlots(entry, preset, initialIntent));
  const [trusted, setTrusted] = useState(entry?.trusted ?? false);
  const [variants, setVariants] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [missing, setMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  // Trust is set only on a published entry (the server refuses it otherwise); an entry already trusted may drop it.
  const canTrust = !!entry && (entry.state === 'published' || entry.trusted);
  const spec = PHRASE_INTENTS[intent];

  function chooseIntent(next: PhraseIntent) {
    setIntent(next);
    setSlots(defaultSlots(next));
  }

  async function addAll(phrases: string[]) {
    const failed: string[] = [];
    const messages: string[] = [];
    for (const text of phrases) {
      try {
        await addEntry(api, { language, phrase: text, intent, slots, trusted: false });
      } catch (error) {
        failed.push(text);
        messages.push(
          phrases.length > 1
            ? t('voicePhrasesAdmin.form.variantFailed', {
                phrase: text,
                error: adminErrorText(error, shownIn),
              })
            : adminErrorText(error, shownIn),
        );
      }
    }
    return { failed, messages };
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const main = tidy(phrase);
    if (main === '') {
      setMissing(true);
      return;
    }
    setSaving(true);
    setErrors([]);
    try {
      if (entry) {
        // Trust belongs to the words as published: a new phrase, command or value is not trusted until it is
        // published again (the server refuses `trusted` with `not_published` otherwise).
        const reworded = saysSomethingElse(entry, main, intent, slots);
        const keepsTrust = canTrust && trusted && !reworded;
        await changeEntry(api, entry, { phrase: main, intent, slots, trusted: keepsTrust });
        onSaved(
          t(
            canTrust && trusted && reworded
              ? 'voicePhrasesAdmin.form.savedUntrusted'
              : 'voicePhrasesAdmin.form.saved',
            { phrase: main },
          ),
        );
        return;
      }
      const extra = variants.split('\n').map(tidy).filter(Boolean);
      const { failed, messages } = await addAll([main, ...extra]);
      if (failed.length === 0) {
        onSaved(t('voicePhrasesAdmin.form.added', { phrase: main }));
        return;
      }
      // Keep only what was not added, so saving again does not add a phrase twice.
      const [first, ...rest] = failed;
      setPhrase(first);
      setVariants(rest.join('\n'));
      setErrors(messages);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        onStale(adminErrorText(error, shownIn));
        return;
      }
      setErrors([adminErrorText(error, shownIn)]);
    } finally {
      setSaving(false);
      refresh();
    }
  }

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="phrase-dialog-title">
      <form onSubmit={(event) => void save(event)} noValidate>
        <DialogTitle id="phrase-dialog-title">
          {t(entry ? 'voicePhrasesAdmin.form.titleEdit' : 'voicePhrasesAdmin.form.titleAdd')}
          {' · '}
          {t(`voicePhrasesAdmin.languages.${language}`)}
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <Alert severity="info" role="note">
              {t('voicePhrasesAdmin.form.privacy')}
            </Alert>
            <TextField
              label={t('voicePhrasesAdmin.form.phrase')}
              value={phrase}
              onChange={(e) => {
                setPhrase(e.target.value);
                setMissing(false);
              }}
              error={missing}
              helperText={
                missing
                  ? t('voicePhrasesAdmin.form.required')
                  : t('voicePhrasesAdmin.form.phraseHelp')
              }
              required
              autoFocus
              autoComplete="off"
              slotProps={{
                htmlInput: { lang: language, autoCapitalize: 'none', spellCheck: false },
              }}
            />
            <TextField
              select
              label={t('voicePhrasesAdmin.form.intent')}
              value={intent}
              onChange={(e) => chooseIntent(e.target.value as PhraseIntent)}
            >
              {INTENTS.map((key) => (
                <MenuItem key={key} value={key}>
                  {intentText(key, shownIn)}
                </MenuItem>
              ))}
            </TextField>
            {Object.entries(spec.slots).map(([name, choices]) => (
              <TextField
                key={name}
                select
                label={slotLabel(name, shownIn)}
                value={choiceValue(slots[name] ?? null)}
                onChange={(e) =>
                  setSlots({ ...slots, [name]: e.target.value === '' ? null : e.target.value })
                }
              >
                {choices.map((choice) => (
                  <MenuItem key={choiceValue(choice)} value={choiceValue(choice)}>
                    {slotValueText(name, choice, shownIn)}
                  </MenuItem>
                ))}
              </TextField>
            ))}
            {entry ? (
              <div>
                <FormControlLabel
                  control={
                    <Switch
                      checked={canTrust && trusted}
                      onChange={(e) => setTrusted(e.target.checked)}
                      disabled={!canTrust}
                    />
                  }
                  label={t('voicePhrasesAdmin.form.trusted')}
                />
                <FormHelperText>
                  {canTrust
                    ? t('voicePhrasesAdmin.form.trustedHelp')
                    : t('voicePhrasesAdmin.form.trustedDisabled')}
                </FormHelperText>
              </div>
            ) : (
              <TextField
                label={t('voicePhrasesAdmin.form.variants')}
                value={variants}
                onChange={(e) => setVariants(e.target.value)}
                helperText={t('voicePhrasesAdmin.form.variantsHelp')}
                multiline
                minRows={2}
                autoComplete="off"
                slotProps={{
                  htmlInput: { lang: language, autoCapitalize: 'none', spellCheck: false },
                }}
              />
            )}
            {errors.length > 0 && (
              <Alert severity="error" role="alert">
                {errors.map((message) => (
                  <div key={message}>{message}</div>
                ))}
              </Alert>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} sx={{ minHeight: 44 }}>
            {t('voicePhrasesAdmin.form.cancel')}
          </Button>
          <Button type="submit" variant="contained" disabled={saving} sx={{ minHeight: 44 }}>
            {saving ? t('voicePhrasesAdmin.form.saving') : t('voicePhrasesAdmin.form.save')}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
