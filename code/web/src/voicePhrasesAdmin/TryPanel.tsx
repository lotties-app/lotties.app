import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Box, Button, Paper, Stack, TextField, Typography } from '@mui/material';
import { useLocale } from '../i18n/useLocale';
import { SegmentedControl } from '../ui/form';
import type { UnitSystem } from '../units/system';
import type { BrowserCheck } from './browserCheck';
import { unknownWordsOf } from './browserCheck';
import { useModelWords } from './modelWords';
import { tierReasonText, tryOutcomeText } from './phraseTexts';
import { tryPhrase, type TryMode } from './tryPhrase';
import { PHRASE_LANGUAGES, type PhraseLanguage } from './voicePhrasesApi';

interface Tried {
  text: string;
  language: PhraseLanguage;
  mode: TryMode;
  units: UnitSystem;
}

/** The words of a sentence as the model spells them: numbers and punctuation are not words of its list. */
const lettersOnly = (text: string) =>
  text
    .replace(/[^\p{L}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const MODES: readonly TryMode[] = ['wake', 'tap'];
const UNITS: readonly UnitSystem[] = ['metric', 'us'];

interface Props {
  check: BrowserCheck | null;
}

/**
 * "Try this phrase" (design 53 section 6): one sentence read by this build's parser with the draft's kept phrases, in
 * the browser only, on a synthetic empty context. The sentence never leaves this component.
 */
export function TryPanel({ check }: Props) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const words = useModelWords();
  const [text, setText] = useState('');
  const [language, setLanguage] = useState<PhraseLanguage>('pt-BR');
  const [mode, setMode] = useState<TryMode>('wake');
  const [units, setUnits] = useState<UnitSystem>('metric');
  const [tried, setTried] = useState<Tried | null>(null);

  const result = useMemo(
    () =>
      tried && {
        ...tryPhrase({ ...tried, phrases: check?.applied[tried.language] ?? null }),
        mode: tried.mode,
      },
    [tried, check],
  );
  const triedWords = tried ? words[tried.language] : 'loading';
  const lacking =
    tried && typeof triedWords !== 'string'
      ? unknownWordsOf(lettersOnly(tried.text), triedWords)
      : [];

  function run(event: FormEvent) {
    event.preventDefault();
    if (text.trim() === '') return;
    setTried({ text: text.trim(), language, mode, units });
  }

  return (
    <Stack spacing={2} component="form" onSubmit={run} noValidate>
      <Typography component="h2" variant="h6">
        {t('voicePhrasesAdmin.try.title')}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {t('voicePhrasesAdmin.try.note')}
      </Typography>
      <SegmentedControl<PhraseLanguage>
        value={language}
        onChange={(next) => next && setLanguage(next)}
        aria-label={t('voicePhrasesAdmin.languages.label')}
        options={PHRASE_LANGUAGES.map((value) => ({
          value,
          label: t(`voicePhrasesAdmin.languages.${value}`),
        }))}
      />
      <SegmentedControl<TryMode>
        value={mode}
        onChange={(next) => next && setMode(next)}
        aria-label={t('voicePhrasesAdmin.try.mode')}
        options={MODES.map((value) => ({
          value,
          label: t(`voicePhrasesAdmin.try.modes.${value}`),
        }))}
      />
      <SegmentedControl<UnitSystem>
        value={units}
        onChange={(next) => next && setUnits(next)}
        aria-label={t('voicePhrasesAdmin.try.units')}
        options={UNITS.map((value) => ({
          value,
          label: t(`voicePhrasesAdmin.try.unitOptions.${value}`),
        }))}
      />
      <TextField
        label={t('voicePhrasesAdmin.try.sentence')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        helperText={t('voicePhrasesAdmin.try.sentenceHelp')}
        autoComplete="off"
        slotProps={{ htmlInput: { lang: language, autoCapitalize: 'none', spellCheck: false } }}
      />
      <Box>
        <Button
          type="submit"
          variant="contained"
          disabled={text.trim() === ''}
          sx={{ minHeight: 44 }}
        >
          {t('voicePhrasesAdmin.try.run')}
        </Button>
      </Box>
      {result && (
        <Paper
          variant="outlined"
          component="section"
          aria-labelledby="try-result-title"
          data-testid="try-result"
          sx={{ p: 2 }}
        >
          <Typography component="h3" variant="subtitle2" id="try-result-title">
            {t('voicePhrasesAdmin.try.result')}
          </Typography>
          <Typography sx={{ mt: 0.5, fontWeight: 600 }}>
            {tryOutcomeText(result, result.mode, locale)}
          </Typography>
          {result.outcome.kind === 'asks' && (
            <>
              <Typography variant="body2" sx={{ mt: 1 }}>
                {t('voicePhrasesAdmin.try.reasonsTitle')}
              </Typography>
              <Box component="ul" sx={{ m: 0, pl: 3 }}>
                {result.outcome.reasons.map((reason) => (
                  <li key={reason}>{tierReasonText(reason)}</li>
                ))}
              </Box>
            </>
          )}
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            {result.phrase
              ? t('voicePhrasesAdmin.try.byPhrase', { phrase: result.phrase.phrase })
              : t('voicePhrasesAdmin.try.builtIn')}
          </Typography>
          {lacking.length > 0 && (
            <Alert severity="warning" role="status" sx={{ mt: 1 }}>
              {t('voicePhrasesAdmin.list.unknownWords', { words: lacking.join(', ') })}
            </Alert>
          )}
        </Paper>
      )}
    </Stack>
  );
}
