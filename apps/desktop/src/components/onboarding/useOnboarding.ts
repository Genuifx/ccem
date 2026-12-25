import { useCallback, useEffect, useState } from 'react';
import { isFirstRun, markOnboarding, REPLAY_ONBOARDING_EVENT } from './firstRun';

export function useOnboarding(ready: boolean, environments: ReadonlyArray<{ name: string }>) {
  const [open, setOpen] = useState(false);
  const [decided, setDecided] = useState(false);

  // Decide during the render that first reveals the workspace, so a new user
  // never sees one frame of the empty app underneath.
  if (ready && !decided) {
    setDecided(true);
    setOpen(isFirstRun(environments));
  }

  useEffect(() => {
    if (!decided) return;
    if (open) markOnboarding('pending');
    else if (environments.length > 0) markOnboarding('done');
  }, [decided, environments.length, open]);

  useEffect(() => {
    const replay = () => setOpen(true);
    window.addEventListener(REPLAY_ONBOARDING_EVENT, replay);
    return () => window.removeEventListener(REPLAY_ONBOARDING_EVENT, replay);
  }, []);

  return { open, close: useCallback(() => setOpen(false), []) };
}
