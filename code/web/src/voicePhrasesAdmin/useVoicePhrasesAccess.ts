import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '../api/ApiClientContext';
import { useAuth } from '../auth/useAuth';
import { isNativeApp } from '../platform/nativeApp';
import { useOnline } from '../sync/useOnline';
import { fetchVoicePhrasesMe, type VoicePhrasesMe } from './voicePhrasesApi';

export const voicePhrasesKey = ['voicePhrasesAdmin'] as const;
export const voicePhrasesMeKey = (accountId: string | null) =>
  [...voicePhrasesKey, 'me', accountId] as const;

/**
 * The signed-in person's voice phrases admin access (`GET /voice-phrases/admin/me`), asked once per session and
 * account, kept in memory only, as `useBoardAccess`. `undefined` while unknown, `null` when there is none (the feature
 * off, no `lotties-voice-admin` role, the native app). Never blocks a render and never retries.
 */
export function useVoicePhrasesAccess(): {
  access: VoicePhrasesMe | null | undefined;
  failed: boolean;
  refetch: () => void;
} {
  const api = useApiClient();
  const { isAuthenticated, accountId } = useAuth();
  const online = useOnline();
  const native = isNativeApp();
  const query = useQuery({
    queryKey: voicePhrasesMeKey(accountId),
    queryFn: ({ signal }) => fetchVoicePhrasesMe(api, signal),
    enabled: isAuthenticated && online && !native,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    retryOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return {
    access: native ? null : query.data,
    failed: !native && query.isError,
    refetch: () => void query.refetch(),
  };
}
