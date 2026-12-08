import { useQueryClient } from '@tanstack/react-query';
import { voicePhrasesKey } from './useVoicePhrasesAccess';

export const draftKey = [...voicePhrasesKey, 'draft'] as const;
export const versionsKey = [...voicePhrasesKey, 'versions'] as const;
export const changesKey = [...voicePhrasesKey, 'changes'] as const;

/** Reloads what a write may have changed: the draft, the versions, the audit list and `me` (the current version). */
export function useVoicePhrasesRefresh() {
  const queries = useQueryClient();
  return () => {
    void queries.invalidateQueries({ queryKey: draftKey });
    void queries.invalidateQueries({ queryKey: versionsKey });
    void queries.invalidateQueries({ queryKey: changesKey });
    void queries.invalidateQueries({ queryKey: [...voicePhrasesKey, 'me'] });
  };
}
