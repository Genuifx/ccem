const STORAGE_KEY = 'ccem-onboarding';

export const REPLAY_ONBOARDING_EVENT = 'ccem:replay-onboarding';

function read() {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return 'done';
  }
}

export function markOnboarding(state: 'pending' | 'done') {
  try {
    window.localStorage.setItem(STORAGE_KEY, state);
  } catch {
    // Without storage the introduction simply stays off.
  }
}

function hasEarlierState() {
  try {
    return Object.keys(window.localStorage).some((key) => key.startsWith('ccem'));
  } catch {
    return true;
  }
}

// Read while modules load: once React mounts, the app writes its own settings
// and a new install can no longer be told apart from an upgrade.
const candidate = typeof window !== 'undefined'
  && (read() === 'pending' || (read() === null && !hasEarlierState()));

/** Possibly a new install. Only the loaded configuration can confirm it. */
export const isFirstRunCandidate = () => candidate && read() !== 'done';

/**
 * CLI users share this configuration, so anyone who already has a provider is
 * not new. An empty list means the configuration is still unknown.
 */
export function isFirstRun(environments: ReadonlyArray<{ name: string }>) {
  return isFirstRunCandidate() && environments.length === 1 && environments[0].name === 'official';
}
