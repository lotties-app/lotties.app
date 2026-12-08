import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Box, Button, Paper, Stack, Typography } from '@mui/material';
import { useApiClient } from '../api/ApiClientContext';
import { ApiError } from '../api/ApiError';
import { formatList } from '../i18n/format';
import { ConfirmDialog } from '../settings/ConfirmDialog';
import { browserReport, type BrowserCheck } from './browserCheck';
import { adminErrorText, checkFailedProblems, problemText } from './phraseTexts';
import { useScreenLanguage } from './screenLanguageContext';
import { useVoicePhrasesRefresh } from './voicePhrasesQueries';
import {
  checkDraft,
  publishDraft,
  resetDraft,
  type Draft,
  type ServerCheck,
  type ServerProblem,
} from './voicePhrasesApi';

interface ProblemListProps {
  draft: Draft;
  problems: readonly Pick<ServerProblem, 'entryId' | 'problem' | 'conflictsWith'>[];
}

/** Server problems with the phrase each one is about. */
function ProblemList({ draft, problems }: ProblemListProps) {
  const { t } = useTranslation();
  const { language } = useScreenLanguage();
  const phraseOf = (id: string | null) => draft.entries.find((e) => e.id === id)?.phrase;
  return (
    <Box component="ul" sx={{ m: 0, pl: 3 }} data-testid="server-problems">
      {problems.map((p, index) => (
        <li key={`${p.entryId ?? 'list'}-${p.problem}-${index}`}>
          {phraseOf(p.entryId) ? `“${phraseOf(p.entryId)}”: ` : ''}
          {problemText(p.problem, language)}
          {phraseOf(p.conflictsWith) && (
            <>
              {' '}
              (
              {t('voicePhrasesAdmin.problems.conflictsWith', { phrase: phraseOf(p.conflictsWith) })}
              )
            </>
          )}
        </li>
      ))}
    </Box>
  );
}

function BrowserCheckSummary({ check }: { check: BrowserCheck | null }) {
  const { t } = useTranslation();
  const { language } = useScreenLanguage();
  if (check === null) {
    return (
      <Typography color="text.secondary">
        {t('voicePhrasesAdmin.check.vocabularyLoading')}
      </Typography>
    );
  }
  return (
    <Stack spacing={1}>
      {check.ok ? (
        <Alert severity="success" role="status">
          {t('voicePhrasesAdmin.check.ok')}
        </Alert>
      ) : (
        <Alert severity="error" role="status">
          {t('voicePhrasesAdmin.check.failing', { count: check.dropped.length })}
        </Alert>
      )}
      {check.unknown.length > 0 && (
        <Alert severity="warning" role="status">
          {t('voicePhrasesAdmin.check.unknown', { count: check.unknown.length })}
        </Alert>
      )}
      {check.vocabularyUnchecked.length > 0 && (
        <Alert severity="info" role="status">
          {t('voicePhrasesAdmin.check.vocabularyUnchecked', {
            languages: formatList(
              check.vocabularyUnchecked.map((l) => t(`voicePhrasesAdmin.languages.${l}`)),
              'conjunction',
              language,
            ),
          })}
        </Alert>
      )}
      <Typography variant="body2" color="text.secondary">
        {t('voicePhrasesAdmin.check.buildNote')}
      </Typography>
    </Stack>
  );
}

interface Props {
  draft: Draft;
  check: BrowserCheck | null;
  announce: (text: string) => void;
}

/**
 * Publish (design 53 sections 3.5 and 6): the differences, the browser check (blocking), the server check (run on
 * demand, blocking), then publish with the draft hash both checks saw. Reset the draft back to the current version.
 */
export function PublishPanel({ draft, check, announce }: Props) {
  const { t } = useTranslation();
  const { language } = useScreenLanguage();
  const api = useApiClient();
  const refresh = useVoicePhrasesRefresh();
  const [server, setServer] = useState<ServerCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [failure, setFailure] = useState<{
    text: string;
    problems: ProblemListProps['problems'];
  } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  const added = draft.entries.filter((e) => e.state === 'new').length;
  const changed = draft.entries.filter((e) => e.state === 'changed').length;
  const removed = draft.removed.length;
  const hasChanges = added + changed + removed > 0;
  const serverFresh = server !== null && server.draftSha256 === draft.draftSha256;
  const browserOk = check?.ok === true;
  const canPublish = hasChanges && browserOk && serverFresh && server.ok && !publishing;

  async function runServerCheck() {
    setChecking(true);
    setFailure(null);
    try {
      setServer(await checkDraft(api));
    } catch (error) {
      setFailure({ text: adminErrorText(error, language), problems: [] });
    } finally {
      setChecking(false);
    }
  }

  async function publish() {
    if (check === null) return;
    setPublishing(true);
    setFailure(null);
    try {
      const version = await publishDraft(api, draft.draftSha256, browserReport(check));
      setServer(null);
      announce(t('voicePhrasesAdmin.publish.published', { version: version.version }));
    } catch (error) {
      setFailure({ text: adminErrorText(error, language), problems: checkFailedProblems(error) });
      if (error instanceof ApiError && error.status === 409) setServer(null);
    } finally {
      setPublishing(false);
      refresh();
    }
  }

  async function reset() {
    setResetting(true);
    try {
      const next = await resetDraft(api);
      setConfirmReset(false);
      setServer(null);
      announce(t('voicePhrasesAdmin.publish.resetDone', { version: next.currentVersion }));
    } catch (error) {
      setConfirmReset(false);
      setFailure({ text: adminErrorText(error, language), problems: [] });
    } finally {
      setResetting(false);
      refresh();
    }
  }

  let blockedText: string | null = null;
  if (hasChanges && check !== null && !browserOk)
    blockedText = t('voicePhrasesAdmin.publish.blocked');
  else if (hasChanges && serverFresh && !server.ok)
    blockedText = t('voicePhrasesAdmin.publish.blocked');
  else if (hasChanges && !serverFresh) blockedText = t('voicePhrasesAdmin.publish.needsServer');

  return (
    <Stack spacing={2}>
      <Typography component="h2" variant="h6">
        {t('voicePhrasesAdmin.publish.title')}
      </Typography>
      <Typography color="text.secondary">
        {t('voicePhrasesAdmin.publish.currentVersion', { version: draft.currentVersion })}
      </Typography>
      <Typography data-testid="publish-summary">
        {hasChanges
          ? t('voicePhrasesAdmin.publish.summary', { added, changed, removed })
          : t('voicePhrasesAdmin.publish.noChanges')}
      </Typography>
      <Alert severity="info" role="note">
        {t('voicePhrasesAdmin.publish.audience')}
      </Alert>

      <Paper
        variant="outlined"
        component="section"
        aria-labelledby="browser-check-title"
        sx={{ p: 2 }}
      >
        <Typography component="h3" variant="subtitle1" id="browser-check-title" sx={{ mb: 1 }}>
          {t('voicePhrasesAdmin.check.title')}
        </Typography>
        <BrowserCheckSummary check={check} />
      </Paper>

      <Paper
        variant="outlined"
        component="section"
        aria-labelledby="server-check-title"
        sx={{ p: 2 }}
      >
        <Typography component="h3" variant="subtitle1" id="server-check-title" sx={{ mb: 1 }}>
          {t('voicePhrasesAdmin.publish.server')}
        </Typography>
        <Stack spacing={1}>
          {server && !serverFresh && (
            <Alert severity="warning" role="status">
              {t('voicePhrasesAdmin.publish.serverStale')}
            </Alert>
          )}
          {serverFresh && server.ok && (
            <Alert severity="success" role="status">
              {t('voicePhrasesAdmin.publish.serverOk', { bytes: server.documentBytes })}
            </Alert>
          )}
          {serverFresh && !server.ok && (
            <Alert severity="error" role="status">
              {t('voicePhrasesAdmin.publish.serverProblems', { count: server.problems.length })}
              <ProblemList draft={draft} problems={server.problems} />
            </Alert>
          )}
          <Box>
            <Button
              variant="outlined"
              onClick={() => void runServerCheck()}
              disabled={checking}
              sx={{ minHeight: 44 }}
            >
              {checking
                ? t('voicePhrasesAdmin.publish.serverRunning')
                : t('voicePhrasesAdmin.publish.runServer')}
            </Button>
          </Box>
        </Stack>
      </Paper>

      {failure && (
        <Alert severity="error" role="alert" onClose={() => setFailure(null)}>
          {failure.text}
          {failure.problems.length > 0 && <ProblemList draft={draft} problems={failure.problems} />}
        </Alert>
      )}
      {blockedText && <Typography color="text.secondary">{blockedText}</Typography>}
      <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }}>
        <Button
          variant="contained"
          onClick={() => void publish()}
          disabled={!canPublish}
          sx={{ minHeight: 44 }}
        >
          {publishing
            ? t('voicePhrasesAdmin.publish.publishing')
            : t('voicePhrasesAdmin.publish.publish')}
        </Button>
        <Button
          color="error"
          onClick={() => setConfirmReset(true)}
          disabled={!hasChanges}
          sx={{ minHeight: 44 }}
        >
          {t('voicePhrasesAdmin.publish.reset')}
        </Button>
      </Stack>
      {confirmReset && (
        <ConfirmDialog
          title={t('voicePhrasesAdmin.publish.resetTitle')}
          body={t('voicePhrasesAdmin.publish.resetText', { version: draft.currentVersion })}
          confirmLabel={t('voicePhrasesAdmin.publish.reset')}
          pending={resetting}
          onCancel={() => setConfirmReset(false)}
          onConfirm={() => void reset()}
        />
      )}
    </Stack>
  );
}
