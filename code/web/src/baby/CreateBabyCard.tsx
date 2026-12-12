import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Collapse, Stack, Typography } from '@mui/material';
import { INVITE_PATH, stashPendingInvite } from '../invite/inviteToken';
import { PasteInviteLink } from '../invite/PasteInviteLink';
import { ErrorNotice } from '../settings/ErrorNotice';
import { useServerAction } from '../settings/useServerAction';
import { CategoryIcon } from '../ui/CategoryIcon';
import { BabyForm } from './BabyForm';
import { useBabyActions } from './useBabyActions';

/**
 * "I have an invite link": a person invited to a family whose sign-up ended here (it continued in
 * another browser, where the invite opened before signing up is not known) pastes the link and
 * joins through the invite page, which uses the token once.
 */
function HaveInviteLink() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  return (
    <Stack spacing={1}>
      <Button
        onClick={() => setOpen((shown) => !shown)}
        aria-expanded={open}
        sx={{ minHeight: 44, alignSelf: 'center' }}
      >
        {t('invite.haveLink')}
      </Button>
      <Collapse in={open} unmountOnExit>
        <PasteInviteLink
          onToken={(token) => {
            stashPendingInvite(token);
            navigate(INVITE_PATH);
          }}
        />
      </Collapse>
    </Stack>
  );
}

/** Now when there is no baby yet: create the first one (needs a connection), or join by invite. */
export function CreateBabyCard() {
  const { t } = useTranslation();
  const { create } = useBabyActions();
  const { run, pending, error, online } = useServerAction();

  return (
    <Card component="section" sx={{ p: 3, my: 2, maxWidth: 420, mx: 'auto' }}>
      <Stack spacing={2}>
        <Stack spacing={1} sx={{ alignItems: 'center', textAlign: 'center' }}>
          <CategoryIcon name="seedling" category="care" size={32} />
          <Typography variant="h4" component="h2">
            {t('baby.noBabyYet')}
          </Typography>
          <Typography color="text.secondary">{t('baby.createPrompt')}</Typography>
        </Stack>
        {!online && <Alert severity="warning">{t('errors.offline')}</Alert>}
        <ErrorNotice message={error} />
        <BabyForm
          submitLabel={t('baby.create')}
          disabled={!online}
          pending={pending}
          onSubmit={(request) => void run(() => create(request))}
        />
        <HaveInviteLink />
      </Stack>
    </Card>
  );
}
