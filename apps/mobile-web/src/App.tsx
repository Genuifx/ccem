import { useCallback, useEffect, useState } from 'react';
import ComputerIcon from '@hugeicons/core-free-icons/ComputerIcon';
import type { PairingOffer } from '@ccem/relay-protocol';
import { Header } from './components/Header';
import { Icon } from './components/Icon';
import { t } from './lib/i18n';
import { takePairingOffer } from './lib/pairing';
import { deleteHost, listHosts, type HostRecord } from './lib/storage';
import { NewSessionScreen } from './screens/NewSessionScreen';
import { PairScreen } from './screens/PairScreen';
import { SessionListScreen } from './screens/SessionListScreen';
import { SessionScreen } from './screens/SessionScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { dropConnection } from './lib/connection';

type View =
  | { name: 'hosts' }
  | { name: 'sessions'; hostId: string }
  | { name: 'session'; hostId: string; runtimeId: string }
  | { name: 'new'; hostId: string }
  | { name: 'settings'; hostId: string };

const initialPairing = takePairingOffer();

export function App() {
  const [hosts, setHosts] = useState<HostRecord[] | null>(null);
  const [view, setView] = useState<View>({ name: 'hosts' });
  const [pairing, setPairing] = useState<{ offer: PairingOffer | null; error: string | null } | null>(
    initialPairing.offer || initialPairing.error ? initialPairing : null,
  );

  const reload = useCallback(async () => {
    const list = await listHosts();
    setHosts(list);
    return list;
  }, []);

  useEffect(() => {
    void reload().then((list) => {
      if (list.length === 1 && !pairing) navigate({ name: 'sessions', hostId: list[0]!.hostId }, true);
    });
    const onPop = (event: PopStateEvent) => setView((event.state as View | null) ?? { name: 'hosts' });
    // A pairing link opened in an already-open tab only changes the hash.
    const onHash = () => {
      const next = takePairingOffer();
      if (next.offer || next.error) setPairing(next);
    };
    addEventListener('popstate', onPop);
    addEventListener('hashchange', onHash);
    return () => {
      removeEventListener('popstate', onPop);
      removeEventListener('hashchange', onHash);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function navigate(next: View, replace = false) {
    if (replace) history.replaceState(next, '');
    else history.pushState(next, '');
    setView(next);
  }
  const back = () => history.back();

  if (!hosts) return null;

  if (pairing) {
    return (
      <PairScreen
        offer={pairing.offer}
        error={pairing.error}
        onPaired={(host) => {
          setPairing(null);
          void reload().then(() => navigate({ name: 'sessions', hostId: host.hostId }, true));
        }}
      />
    );
  }

  if (!hosts.length) return <PairScreen offer={null} error={null} onPaired={() => {}} />;

  const host = 'hostId' in view ? hosts.find((h) => h.hostId === view.hostId) : undefined;
  const canGoBackToHosts = hosts.length > 1 ? back : undefined;

  if (host && view.name === 'session') return <SessionScreen key={view.runtimeId} host={host} runtimeId={view.runtimeId} onBack={back} />;
  if (host && view.name === 'new') {
    return <NewSessionScreen host={host} onBack={back} onCreated={(runtimeId) => navigate({ name: 'session', hostId: host.hostId, runtimeId }, true)} />;
  }
  if (host && view.name === 'settings') {
    return (
      <SettingsScreen
        host={host}
        onBack={back}
        onForgotten={() => void reload().then(() => navigate({ name: 'hosts' }, true))}
      />
    );
  }
  if (host && view.name === 'sessions') {
    return (
      <SessionListScreen
        host={host}
        onBack={canGoBackToHosts}
        onOpen={(runtimeId) => navigate({ name: 'session', hostId: host.hostId, runtimeId })}
        onNew={() => navigate({ name: 'new', hostId: host.hostId })}
        onSettings={() => navigate({ name: 'settings', hostId: host.hostId })}
      />
    );
  }

  return (
    <div className="flex min-h-full flex-col" data-testid="host-list">
      <Header title={t('hosts')} />
      <ul>
        {hosts.map((item) => (
          <li key={item.hostId}>
            <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-muted" onClick={() => navigate({ name: 'sessions', hostId: item.hostId })}>
              <Icon icon={ComputerIcon} className="text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.hostLabel}</span>
                <span className="block truncate text-xs text-muted-foreground">{item.relayOrigin}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Called when a host reports this device as revoked. */
export async function forgetRevokedHost(hostId: string) {
  dropConnection(hostId);
  await deleteHost(hostId);
}
