import { useTranslation } from 'react-i18next';
import { lazy, Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Box, CircularProgress } from '@mui/material';
import { canLog } from '../baby/permissions';
import { BottleLevelPromptHost } from '../events/BottleLevelPromptHost';
import { DeletedEventSnackbar } from '../events/DeletedEventSnackbar';
import { RejectedChangeSnackbar } from '../sync/RejectedChangeSnackbar';
import { NotificationLinkProvider } from '../notifications/NotificationLinkProvider';
import { useCloseResolvedNotifications } from '../notifications/useCloseResolvedNotifications';
import { usePushReconcile } from '../notifications/usePushReconcile';
import { UndoSnackbar } from '../ui/UndoSnackbar';
import { useSelectedBaby } from '../baby/SelectedBabyContext';
import { SelectedBabyProvider } from '../baby/SelectedBabyProvider';
import { CONTENT_MAX_WIDTH } from '../theme/tokens';
import { AddSheetProvider } from './AddSheetProvider';
import { TopBar } from './TopBar';
import { BottomNav } from './BottomNav';
import { ErrorBoundary } from './ErrorBoundary';
import { NAV_CONTENT_PADDING } from './navMetrics';
import { OffTabAdd } from './OffTabAdd';
import { PolicyUpdatedNotice } from '../consent/PolicyUpdatedNotice';
import { DemoBanner } from './DemoBanner';
import { SessionBanner } from './SessionBanner';
import { NightFeedBanner } from './NightFeedBanner';

/**
 * The wake word host and its state line (docs/design/51-wake-word.md section 3.6): absent, with its chunk, from builds
 * without VITE_WAKE_WORD; in a build with it, it renders only inside the Android app when the service exists.
 */
const HandsFreeWakeHost =
  import.meta.env.VITE_WAKE_WORD === 'true'
    ? lazy(() => import('../wakeWord/HandsFreeWakeHost'))
    : null;

/** Tabs that open the More sheet themselves; every other page gets `OffTabAdd`. */
const OWN_ADD_FLOW = ['/', '/day'];

function ShellBody() {
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const { baby } = useSelectedBaby();
  const writable = !!baby && canLog(baby);
  usePushReconcile();
  useCloseResolvedNotifications();
  return (
    <AddSheetProvider enabled={writable}>
      <Box
        sx={{
          minHeight: '100dvh',
          bgcolor: 'background.default',
          pl: 'env(safe-area-inset-left)',
          pr: 'env(safe-area-inset-right)',
        }}
      >
        <Box
          sx={{
            minHeight: '100dvh',
            display: 'flex',
            flexDirection: 'column',
            maxWidth: CONTENT_MAX_WIDTH,
            mx: 'auto',
          }}
        >
          <TopBar baby={baby} />
          <DemoBanner />
          <SessionBanner />
          <PolicyUpdatedNotice />
          <NightFeedBanner />
          {HandsFreeWakeHost && (
            <Suspense fallback={null}>
              <HandsFreeWakeHost />
            </Suspense>
          )}
          <Box
            component="main"
            sx={{ flexGrow: 1, px: 2, py: 1, pb: NAV_CONTENT_PADDING, minWidth: 0 }}
          >
            <ErrorBoundary resetKey={pathname}>
              <Suspense fallback={<CircularProgress aria-label={t('app.loadingPage')} />}>
                <Outlet />
              </Suspense>
            </ErrorBoundary>
          </Box>
        </Box>
        <BottomNav />
        <DeletedEventSnackbar />
        <BottleLevelPromptHost />
        <RejectedChangeSnackbar />
        <UndoSnackbar />
        {writable && !OWN_ADD_FLOW.includes(pathname) && <OffTabAdd key={baby.id} baby={baby} />}
      </Box>
    </AddSheetProvider>
  );
}

/** Full-bleed page background with a centred content column (max 480px). */
export function AppShell() {
  return (
    <SelectedBabyProvider>
      <NotificationLinkProvider>
        <ShellBody />
      </NotificationLinkProvider>
    </SelectedBabyProvider>
  );
}
