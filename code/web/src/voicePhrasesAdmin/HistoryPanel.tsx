import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Box, Button, Chip, Paper, Skeleton, Stack, Typography } from '@mui/material';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useApiClient } from '../api/ApiClientContext';
import { catalogTextIn } from '../i18n/catalog';
import { formatDateTime } from '../i18n/format';
import { ConfirmDialog } from '../settings/ConfirmDialog';
import { adminErrorText } from './phraseTexts';
import { useScreenLanguage } from './screenLanguageContext';
import { changesKey, useVoicePhrasesRefresh, versionsKey } from './voicePhrasesQueries';
import {
  fetchChanges,
  fetchVersions,
  republishVersion,
  type Change,
  type VersionSummary,
} from './voicePhrasesApi';

const PAGE = 50;

function VersionRow({
  version,
  current,
  onRepublish,
}: {
  version: VersionSummary;
  current: boolean;
  onRepublish: () => void;
}) {
  const { t } = useTranslation();
  const { language } = useScreenLanguage();
  return (
    <Paper
      variant="outlined"
      component="li"
      data-testid={`version-${version.version}`}
      sx={{
        listStyle: 'none',
        p: 1.5,
        display: 'flex',
        gap: 1,
        alignItems: 'center',
        flexWrap: 'wrap',
      }}
    >
      <Box sx={{ flex: 1, minWidth: 200 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography sx={{ fontWeight: 600 }}>
            {t('voicePhrasesAdmin.history.version', { version: version.version })}
          </Typography>
          {current && (
            <Chip size="small" color="primary" label={t('voicePhrasesAdmin.history.current')} />
          )}
        </Stack>
        <Typography variant="body2" color="text.secondary">
          {t('voicePhrasesAdmin.history.entries', { count: version.entryCount })}
          {' · '}
          {t('voicePhrasesAdmin.history.publishedBy', {
            when: formatDateTime(version.publishedAt, language),
            who: version.publishedBy ?? t('voicePhrasesAdmin.history.deletedAccount'),
          })}
          {version.republishedFrom !== null &&
            ` · ${t('voicePhrasesAdmin.history.republishedFrom', { version: version.republishedFrom })}`}
        </Typography>
      </Box>
      {!current && (
        <Button
          onClick={onRepublish}
          aria-label={t('voicePhrasesAdmin.history.republishLabel', { version: version.version })}
          sx={{ minHeight: 44 }}
        >
          {t('voicePhrasesAdmin.history.republish')}
        </Button>
      )}
    </Paper>
  );
}

function ChangeRow({ change }: { change: Change }) {
  const { t } = useTranslation();
  const { language } = useScreenLanguage();
  const action =
    catalogTextIn(language, 'voicePhrasesAdmin', 'history', 'actions', change.action) !== undefined
      ? t(`voicePhrasesAdmin.history.actions.${change.action as 'add'}`, {
          version: change.version ?? '',
        })
      : change.action;
  return (
    <Typography component="li" variant="body2" sx={{ listStyle: 'none' }}>
      <Box component="span" sx={{ color: 'text.secondary' }}>
        {formatDateTime(change.at, language)} ·{' '}
        {change.actor ?? t('voicePhrasesAdmin.history.deletedAccount')}:
      </Box>{' '}
      {action}
    </Typography>
  );
}

interface Props {
  currentVersion: number;
  announce: (text: string) => void;
}

/** Versions with republish and "turn all phrases off" (republish version 0), and the audit list. */
export function HistoryPanel({ currentVersion, announce }: Props) {
  const { t } = useTranslation();
  const { language } = useScreenLanguage();
  const api = useApiClient();
  const refresh = useVoicePhrasesRefresh();
  const [confirm, setConfirm] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const versions = useQuery({
    queryKey: versionsKey,
    queryFn: ({ signal }) => fetchVersions(api, signal),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const changes = useInfiniteQuery({
    queryKey: changesKey,
    queryFn: ({ signal, pageParam }) => fetchChanges(api, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: Change[]) => (last.length < PAGE ? undefined : last.at(-1)?.at),
    retry: false,
    refetchOnWindowFocus: false,
  });

  async function republish(version: number) {
    setPending(true);
    setFailure(null);
    try {
      const next = await republishVersion(api, version);
      announce(t('voicePhrasesAdmin.history.done', { version: next.version }));
    } catch (error) {
      setFailure(adminErrorText(error, language));
    } finally {
      setConfirm(null);
      setPending(false);
      refresh();
    }
  }

  const list = versions.data ?? [];
  const shownCurrent = list[0]?.version ?? currentVersion;

  return (
    <Stack spacing={2}>
      <Stack
        direction="row"
        sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}
      >
        <Typography component="h2" variant="h6">
          {t('voicePhrasesAdmin.history.title')}
        </Typography>
        <Button
          color="error"
          variant="outlined"
          onClick={() => setConfirm(0)}
          disabled={list.length === 0 || list[0]?.entryCount === 0}
          sx={{ minHeight: 44 }}
        >
          {t('voicePhrasesAdmin.history.turnOff')}
        </Button>
      </Stack>
      {failure && (
        <Alert severity="error" role="alert" onClose={() => setFailure(null)}>
          {failure}
        </Alert>
      )}
      {versions.isPending && <Skeleton variant="rounded" height={120} />}
      {(versions.isError || changes.isError) && (
        <Alert
          severity="error"
          action={
            <Button
              color="inherit"
              onClick={() => {
                void versions.refetch();
                void changes.refetch();
              }}
              sx={{ minHeight: 44 }}
            >
              {t('voicePhrasesAdmin.retry')}
            </Button>
          }
        >
          {t('voicePhrasesAdmin.history.loadFailed')}
        </Alert>
      )}
      {versions.isSuccess && list.length === 0 && (
        <Typography color="text.secondary">{t('voicePhrasesAdmin.history.empty')}</Typography>
      )}
      <Stack component="ul" spacing={1} sx={{ p: 0, m: 0 }}>
        {list.map((version) => (
          <VersionRow
            key={version.version}
            version={version}
            current={version.version === shownCurrent}
            onRepublish={() => setConfirm(version.version)}
          />
        ))}
      </Stack>

      <Typography component="h2" variant="h6">
        {t('voicePhrasesAdmin.history.audit')}
      </Typography>
      {changes.isSuccess && changes.data.pages.flat().length === 0 && (
        <Typography color="text.secondary">{t('voicePhrasesAdmin.history.auditEmpty')}</Typography>
      )}
      <Stack component="ul" spacing={0.75} sx={{ p: 0, m: 0 }}>
        {changes.data?.pages.flat().map((change) => (
          <ChangeRow key={change.id} change={change} />
        ))}
      </Stack>
      {changes.hasNextPage && (
        <Box>
          <Button
            variant="outlined"
            onClick={() => void changes.fetchNextPage()}
            disabled={changes.isFetchingNextPage}
            sx={{ minHeight: 44 }}
          >
            {t('voicePhrasesAdmin.history.loadMore')}
          </Button>
        </Box>
      )}

      {confirm !== null && (
        <ConfirmDialog
          title={
            confirm === 0
              ? t('voicePhrasesAdmin.history.turnOffTitle')
              : t('voicePhrasesAdmin.history.republishTitle', { version: confirm })
          }
          body={
            confirm === 0
              ? t('voicePhrasesAdmin.history.turnOffText')
              : t('voicePhrasesAdmin.history.republishText')
          }
          confirmLabel={
            confirm === 0
              ? t('voicePhrasesAdmin.history.turnOff')
              : t('voicePhrasesAdmin.history.republish')
          }
          pending={pending}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void republish(confirm)}
        />
      )}
    </Stack>
  );
}
