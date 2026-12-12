import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Stack, TextField } from '@mui/material';
import { tokenFromPastedText } from './inviteToken';

interface Props {
  /** Called with the token of a pasted invite link (never with other text). */
  onToken: (token: string) => void;
}

/**
 * Paste an invite link: for a person whose sign-up continued in another browser or app, where the
 * token opened before signing up is not on the device. Only a well-formed token leaves the field.
 */
export function PasteInviteLink({ onToken }: Props) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const token = tokenFromPastedText(text);
    setInvalid(token === null);
    if (token) onToken(token);
  };

  return (
    <Stack component="form" spacing={1.5} onSubmit={submit} noValidate>
      <TextField
        label={t('invite.pasteLabel')}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setInvalid(false);
        }}
        error={invalid}
        helperText={invalid ? t('invite.pasteInvalid') : t('invite.pasteHint')}
        autoComplete="off"
        slotProps={{ htmlInput: { autoCapitalize: 'none', spellCheck: false } }}
      />
      <Button type="submit" variant="outlined" disabled={!text.trim()} sx={{ minHeight: 48 }}>
        {t('invite.accept')}
      </Button>
    </Stack>
  );
}
