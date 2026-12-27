import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Activity, ArrowLeft, ArrowRight, CheckCircle2, KeyRound, MessageCircle, Plus, QrCode, RefreshCw } from '@/lib/lucide-react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/locales';
import { getHermesStatus, performHermesAction, type HermesAction, type HermesPlatform, type HermesRunAction, type HermesStatus } from '@/lib/hermes-ipc';
import { HermesRuntime } from './HermesRuntime';
import { HermesBotAvatar, HermesSteps } from './HermesVisuals';
import './hermes.css';
import { HermesConnectionDrawer } from './HermesConnectionDrawer';
import { HermesBotSidebar, HermesConnectionCard } from './HermesBotSidebar';
import { HermesConnectionDetails, OpenBotChatLink } from './HermesConnectionCard';
import { HermesSessionPane } from './HermesSessionPane';
import { useHermesSessions } from './useHermesSessions';
import { HermesChannelForm, HermesChannelPicker, HermesQrSetup } from './HermesChannelSetup';
import { HermesConversationModel } from './HermesConversationModel';
import { connectionDisplayName, hermesSessionKey, INSTALLING, localizeHermesError, localizeOperationDetail, plainText, platformDisplayName, SETUP_CANCELLABLE, SETUP_WAIT_MS, setupErrorKey, timestamp, TRANSITIONING } from './hermes-presentation';

type Wizard = { kind: 'add'; platformId?: string; manual: boolean } | { kind: 'authorize'; accountRef: string };
type Details = { accountRef: string; editing: boolean };
const PAIRING_ACTIONS = new Set<HermesAction>(['openPairing', 'approvePairing']);
const RUNTIME_ACTIONS = new Set<HermesAction>(['install', 'removeRuntime', 'cancelInstall']);

export function HermesPanel({ children, onOpenSessionLink }: { children?: ReactNode; onOpenSessionLink?: (link: string) => void }) {
  const { t, lang } = useLocale();
  const tRef = useRef(t);
  tRef.current = t;
  const [status, setStatus] = useState<HermesStatus | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [setupRequestError, setSetupRequestError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [busyActions, setBusyActions] = useState<Record<string, HermesAction>>({});
  const [connectionRequestErrors, setConnectionRequestErrors] = useState<Record<string, string | null>>({});
  const [cancelling, setCancelling] = useState(false);
  const [wizard, setWizard] = useState<Wizard | null>(null);
  const [details, setDetails] = useState<Details | null>(null);
  // Undefined follows the most recent session, null is the overview.
  const [selection, setSelection] = useState<string | null | undefined>(undefined);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const returnAccount = useRef<string | null>(null);
  const observedAuthorization = useRef<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const editorHeadingRef = useRef<HTMLHeadingElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const previousViewKey = useRef('closed');
  const mounted = useRef(false);
  const latestStatus = useRef<HermesStatus | null>(null);
  const pendingActions = useRef(new Map<string, { action: HermesAction; id: number }>());
  const actionSequence = useRef(0);
  const scopeSequences = useRef(new Map<string, number>());
  const concurrentActions = useRef(new Set<number>());
  const pendingCancel = useRef(false);
  const pollPending = useRef(false);
  const mutationRevision = useRef(0);
  const setupDeadline = useRef<{ id: string; deadline: number } | null>(null);

  const scrollPane = () => panelRef.current?.querySelector<HTMLElement>('[data-hermes-scroll]');

  const refresh = useCallback(async () => {
    if (pollPending.current) return;
    pollPending.current = true;
    const revision = mutationRevision.current;
    try {
      const next = await getHermesStatus();
      if (mounted.current && revision === mutationRevision.current) { latestStatus.current = next; setStatus(next); setReadError(null); }
    } catch (error) {
      if (mounted.current && revision === mutationRevision.current) setReadError(localizeHermesError(error, tRef.current));
    } finally { pollPending.current = false; }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const interval = window.setInterval(() => { setNow(Date.now()); void refresh(); }, 2000);
    return () => { mounted.current = false; window.clearInterval(interval); };
  }, [refresh]);

  const run: HermesRunAction = async (action, payload, secrets = []) => {
    const isCancel = action === 'cancelInstall';
    const accountRef = payload && 'accountRef' in payload ? payload.accountRef
      : (action === 'disableRoute' || action === 'removeRoute') && payload && 'id' in payload ? latestStatus.current?.routes.find((route) => route.id === payload.id)?.source.accountRef : undefined;
    const scope = accountRef ? `account:${accountRef}` : 'global';
    const globalAction = pendingActions.current.get('global');
    const sameAccountAction = pendingActions.current.get(scope);
    const runtimeBusy = Boolean(globalAction && RUNTIME_ACTIONS.has(globalAction.action)) || INSTALLING.has(latestStatus.current?.installer.state ?? '');
    const interruptPairing = Boolean(accountRef && (action === 'stop' || action === 'removeChannel') && sameAccountAction && PAIRING_ACTIONS.has(sameAccountAction.action));
    if (isCancel) {
      if (!INSTALLING.has(latestStatus.current?.installer.state ?? '') || pendingCancel.current || (globalAction && globalAction.action !== 'install')) return false;
    } else if (pendingCancel.current || runtimeBusy || (sameAccountAction && !interruptPairing)
      || ((action === 'install' || action === 'removeRuntime') && pendingActions.current.size > 0)) return false;
    const id = ++actionSequence.current;
    if (!isCancel) {
      for (const [otherScope, pending] of pendingActions.current) {
        if (otherScope !== scope) {
          concurrentActions.current.add(pending.id);
          concurrentActions.current.add(id);
        }
      }
    }
    scopeSequences.current.set(scope, id);
    ++mutationRevision.current;
    if (isCancel) { pendingCancel.current = true; setCancelling(true); }
    else { pendingActions.current.set(scope, { action, id }); setBusyActions((current) => ({ ...current, [scope]: action })); }
    if (accountRef) setConnectionRequestErrors((current) => ({ ...current, [accountRef]: null }));
    else { setRequestError(null); setSetupRequestError(null); }
    let result: HermesStatus | false = false;
    try {
      const next = await performHermesAction(action, payload);
      if (action === 'configureChannel' && scopeSequences.current.get(scope) === id) {
        if (!accountRef && !next.configuredAccountRef) throw new Error(t('hermes.configurationResultMissing'));
      }
      if (mounted.current && id === actionSequence.current && !concurrentActions.current.has(id)) { latestStatus.current = next; setStatus(next); setReadError(null); }
      result = next;
    } catch (error) {
      if (mounted.current && scopeSequences.current.get(scope) === id) {
        if (accountRef) {
          setConnectionRequestErrors((current) => ({ ...current, [accountRef]: localizeHermesError(error, t, secrets) }));
        }
        else if (action === 'beginSetup' || action === 'cancelSetup') setSetupRequestError(setupErrorKey(error));
        else setRequestError(localizeHermesError(error, t, secrets));
      }
      return false;
    } finally {
      // Reads begun while a mutation was in flight cannot roll back its result.
      ++mutationRevision.current;
      if (isCancel) { pendingCancel.current = false; if (mounted.current) setCancelling(false); }
      else if (pendingActions.current.get(scope)?.id === id) {
        pendingActions.current.delete(scope);
        if (mounted.current) setBusyActions((current) => { const next = { ...current }; delete next[scope]; return next; });
      }
      // Concurrent replies have no backend revision. Read again after each
      // completion rather than guessing which full snapshot was captured last.
      const concurrent = concurrentActions.current.delete(id);
      if (mounted.current && (concurrent || (accountRef && id !== actionSequence.current))) await refresh();
    }
    // A newer same-scope action can start while the final refresh is in flight.
    // Validate after that await before a caller uses this receipt to navigate.
    return mounted.current && scopeSequences.current.get(scope) === id ? result : false;
  };

  const platforms = status?.gateway.platforms ?? [];
  const connections = status?.connections ?? [];
  const setup = status?.setup;
  const setupConnecting = setup?.state === 'connecting';
  const setupPending = Boolean(setup && SETUP_CANCELLABLE.has(setup.state));
  if (setup && setupDeadline.current?.id !== setup.id) setupDeadline.current = { id: setup.id, deadline: Date.now() + SETUP_WAIT_MS };
  const waitDeadline = setupDeadline.current ? Math.min(setupDeadline.current.deadline, setup?.expiresAt === undefined ? Infinity : timestamp(setup.expiresAt)) : undefined;
  const setupExpired = setupPending && waitDeadline !== undefined && waitDeadline <= now;
  const setupState = setupExpired ? 'expired' : setup?.state;
  const setupConnection = connections.find((item) => item.accountRef === setup?.accountRef);
  const setupRecovered = (setup?.error === 'setup_pairing_failed' && Boolean(setupConnection?.pairing)) || (setup?.error === 'setup_connection_failed' && setupConnection?.state === 'running');
  const setupStatusError = setupState === 'error' && !setupRecovered ? setupErrorKey(setup?.error) : null;
  const detailConnection = connections.find((item) => item.accountRef === details?.accountRef);
  const authorizationConnection = wizard?.kind === 'authorize' ? connections.find((item) => item.accountRef === wizard.accountRef) : undefined;
  const platform = platforms.find((item) => item.id === (wizard?.kind === 'add' ? wizard.platformId : authorizationConnection?.platform));
  const editorSetup = setup && setup.platform === platform?.id && (!setup.accountRef || setupPending || setupConnecting) && setup.state !== 'connected' ? setup : undefined;
  const manual = (wizard?.kind === 'add' && wizard.manual) || !platform?.qrSetup;
  const busy = busyActions.global;
  const hasActions = Object.keys(busyActions).length > 0 || cancelling;
  const installed = status?.installer.state === 'installed';
  const runtimeAvailable = installed || Boolean(status?.installer.launch);
  const installAccepted = INSTALLING.has(status?.installer.state ?? '');
  const installing = installAccepted || busy === 'install';
  const runtimeDisabled = cancelling || installing || Boolean(busy && RUNTIME_ACTIONS.has(busy));
  const disabled = Boolean(busy) || runtimeDisabled;
  const discoveryTransitioning = TRANSITIONING.has(status?.gateway.state ?? '');
  const activeConnection = connections.some((item) => item.state === 'running' || TRANSITIONING.has(item.state));
  const recentOperations = [...(status?.operations ?? [])].sort((a, b) => timestamp(b.updatedAt) - timestamp(a.updatedAt)).slice(0, 8);
  const recentDeliveries = [...(status?.deliveries ?? [])].sort((a, b) => timestamp(b.createdAt) - timestamp(a.createdAt)).slice(0, 5);

  useEffect(() => {
    if (!setup) return;
    if (setup.accountRef && (setup.state === 'connected' || setup.state === 'error')) {
      // Only the active scan may advance this wizard. Historical setup results
      // must not hijack a later manual draft or reopen a completed flow.
      setWizard((current) => current?.kind === 'add' && !current.manual && current.platformId === setup.platform
        ? { kind: 'authorize', accountRef: setup.accountRef! } : current);
    } else if (SETUP_CANCELLABLE.has(setup.state) || setup.state === 'connecting') {
      setWizard((current) => {
        if (current) return current;
        listScroll.current = scrollPane()?.scrollTop ?? 0;
        return { kind: 'add', platformId: setup.platform, manual: false };
      });
    }
  }, [setup?.id, setup?.state, setup?.accountRef]);

  useEffect(() => {
    if (!status) return;
    if (details && !detailConnection) setDetails(null);
    if (wizard?.kind === 'authorize') {
      if (authorizationConnection) observedAuthorization.current = wizard.accountRef;
      else if (observedAuthorization.current === wizard.accountRef) setWizard(null);
    } else observedAuthorization.current = null;
  }, [status, details, detailConnection, wizard, authorizationConnection]);

  const { sessions, refresh: refreshSessions } = useHermesSessions(connections.length > 0);
  const botSessions = sessions?.filter((session) => connections.some((item) => item.accountRef === session.accountRef)) ?? null;
  // A vanished session falls back to the most recent one instead of an empty pane.
  const selectedSession = selection === null ? undefined
    : botSessions?.find((session) => hermesSessionKey(session) === selection) ?? botSessions?.[0];
  const selectedConnection = connections.find((item) => item.accountRef === selectedSession?.accountRef);

  const viewKey = wizard?.kind === 'authorize' ? `authorize:${wizard.accountRef}` : wizard ? `${wizard.platformId ?? 'picker'}:${wizard.manual}` : 'closed';
  useLayoutEffect(() => {
    const scroller = scrollPane();
    if (wizard) {
      if (scroller) scroller.scrollTop = 0;
      editorHeadingRef.current?.focus({ preventScroll: true });
    } else if (previousViewKey.current !== 'closed') {
      if (scroller) scroller.scrollTop = listScroll.current;
      const target = returnAccount.current && [...(panelRef.current?.querySelectorAll<HTMLButtonElement>('[data-hermes-open]') ?? [])]
        .find((item) => item.dataset.hermesOpen === returnAccount.current);
      if (target) { target.focus({ preventScroll: true }); target.scrollIntoView?.({ block: 'nearest' }); }
      else addButtonRef.current?.focus({ preventScroll: true });
      returnAccount.current = null;
    }
    previousViewKey.current = viewKey;
  }, [viewKey]);

  const changeWizard = async (next: Wizard | null, accountRef?: string) => {
    if (disabled || setupConnecting) return;
    if (setupPending && setup) {
      const result = await run('cancelSetup', { id: setup.id });
      if (!result) return;
      const latest = result.setup;
      // This action's receipt decides navigation even when its full snapshot was
      // discarded because a different account changed concurrently.
      if (latest && latestStatus.current?.setup?.id === latest.id && SETUP_CANCELLABLE.has(latestStatus.current.setup.state)
        && (latest.state === 'connecting' || latest.accountRef)) {
        latestStatus.current = { ...latestStatus.current, setup: latest };
        setStatus(latestStatus.current);
      }
      if (latest?.state === 'connecting') return;
      if (latest?.accountRef && (latest.state === 'connected' || latest.state === 'error')) {
        setWizard({ kind: 'authorize', accountRef: latest.accountRef });
        return;
      }
    }
    if (mounted.current) {
      setSetupRequestError(null); setRequestError(null);
      if (!next) { returnAccount.current = accountRef ?? null; setHighlighted(accountRef ?? null); }
      else if (!wizard) { setHighlighted(null); listScroll.current = scrollPane()?.scrollTop ?? 0; }
      setWizard(next);
    }
  };
  const connectionProps = (connection: NonNullable<typeof detailConnection>) => {
    const action = busyActions[`account:${connection.accountRef}`];
    const interruptDisabled = runtimeDisabled || Boolean(action && !PAIRING_ACTIONS.has(action));
    return { connection, platform: platforms.find((item) => item.id === connection.platform),
      conversationModels: status?.conversationModels ?? [],
      unavailableModels: status?.unavailableModels ?? [],
      routes: status?.routes.filter((route) => route.source.accountRef === connection.accountRef) ?? [], workspaces: status?.workspaces ?? [],
      disabled: runtimeDisabled || Boolean(action), stopDisabled: interruptDisabled, removeDisabled: interruptDisabled,
      editDisabled: disabled || Boolean(setupConnecting), requestError: connectionRequestErrors[connection.accountRef],
      setupError: setup?.accountRef === connection.accountRef ? setupStatusError : null, run, stateLabel,
      onEdit: () => setDetails({ accountRef: connection.accountRef, editing: true }) };
  };
  const stateLabel = (value: string) => {
    const key = `hermes.state_${value}`;
    const translated = t(key);
    return translated === key ? value : translated;
  };

  const authorized = Boolean(authorizationConnection && status?.routes.some((route) => route.source.accountRef === authorizationConnection.accountRef && route.enabled));
  const showSidebar = runtimeAvailable && connections.length > 0 && !wizard;
  const alert = requestError ?? readError;
  return <div ref={panelRef} className="hermes-shell" data-hermes-panel data-hermes-view={wizard ? 'add' : 'list'}>
    {showSidebar && <HermesBotSidebar sessions={botSessions} selectedKey={selectedSession ? hermesSessionKey(selectedSession) : null}
      overviewAttention={installing || status?.installer.state === 'error'} addDisabled={disabled || installing || Boolean(setupConnecting)}
      addButtonRef={addButtonRef} onSelect={setSelection} onAdd={() => void changeWizard({ kind: 'add', manual: false })}
      onRefresh={() => { setRequestError(null); setSetupRequestError(null); void refresh(); refreshSessions(); }}>
      {(sessionsFor) => connections.map((connection) => <HermesConnectionCard key={connection.accountRef} {...connectionProps(connection)}
        highlighted={highlighted === connection.accountRef} onOpen={() => setDetails({ accountRef: connection.accountRef, editing: false })}>
        {sessionsFor(connection.accountRef)}
      </HermesConnectionCard>)}
    </HermesBotSidebar>}
    {showSidebar && selectedSession && selectedConnection ? <div className="hermes-shell-main">
      {alert && <div role="alert" className="hermes-alert hermes-session-alert">{alert}</div>}
      <HermesSessionPane key={hermesSessionKey(selectedSession)} session={selectedSession} connection={selectedConnection}
        platform={platforms.find((item) => item.id === selectedConnection.platform)} onOpenSessionLink={onOpenSessionLink} />
    </div> : <div className="hermes-shell-main hermes-shell-scroll" data-hermes-scroll><div className="hermes-panel hermes-column">
    {wizard ? <>
      <header className="hermes-wizard-navigation">
        <Button variant="ghost" size="sm" disabled={disabled || setupConnecting} onClick={() => void changeWizard(null)}><ArrowLeft aria-hidden="true" />{t('hermes.backToConnections')}</Button>
        <span className="hermes-caption">{t('hermes.addChannel')}</span>
      </header>
      <section className="hermes-editor hermes-wizard" data-hermes-editor>
        <header className="hermes-editor-header">
          <div className="hermes-editor-heading"><h3 ref={editorHeadingRef} tabIndex={-1}>{wizard.kind === 'authorize' ? t(authorized ? 'hermes.connectionReady' : 'hermes.authorizeConnection') : platform ? platformDisplayName(platform.id, platform.label, t) : t('hermes.choosePlatform')}</h3>
            {!platform && <p>{t('hermes.choosePlatformHint')}</p>}
          </div>
          {wizard.kind === 'add' && platform && <Button size="sm" variant="ghost" disabled={disabled || setupConnecting} onClick={() => void changeWizard({ kind: 'add', manual: false })}><ArrowLeft className="h-4 w-4" aria-hidden="true" />{t('hermes.changePlatform')}</Button>}
        </header>
        <HermesSteps current={wizard.kind === 'authorize' ? 3 : platform ? 2 : 1} />
        <div className="hermes-editor-content">
          {(requestError ?? readError) && <p role="alert" className="hermes-alert">{requestError ?? readError}</p>}
          {setupRequestError && <p role="alert" className="hermes-alert" data-hermes-setup-request-error>{t(setupRequestError)}</p>}
          {wizard.kind === 'authorize' ? authorizationConnection ? <>
            {authorized ? <div className="hermes-complete" role="status"><CheckCircle2 aria-hidden="true" /><h4>{t('hermes.connectionReady')}</h4><p>{t('hermes.connectionReadyHint')}</p>
              <div className="hermes-complete-config">
                <div className="hermes-bot-identity-card my-2">
                  <div className="hermes-bot-identity-main">
                    <HermesBotAvatar platform={authorizationConnection.platform} avatarDataUrl={authorizationConnection.botProfile?.avatarDataUrl} name={connectionDisplayName(authorizationConnection, platform?.label, t)} />
                    <div className="hermes-bot-identity-copy">
                      <h4>{connectionDisplayName(authorizationConnection, platform?.label, t)}</h4>
                      <div className="hermes-bot-identity-meta">
                        <span>{platformDisplayName(authorizationConnection.platform, platform?.label, t)}</span>
                        {authorizationConnection.botProfile?.handle && <span className="font-mono">· {authorizationConnection.botProfile.handle}</span>}
                      </div>
                    </div>
                  </div>
                  <OpenBotChatLink platform={authorizationConnection.platform} platformLabel={platformDisplayName(authorizationConnection.platform, platform?.label, t)} openUrl={authorizationConnection.botProfile?.openUrl} />
                </div>
                <HermesConversationModel connection={authorizationConnection} models={status?.conversationModels ?? []} unavailableModels={status?.unavailableModels ?? []} disabled={runtimeDisabled || Boolean(busyActions[`account:${authorizationConnection.accountRef}`])} run={run} />
              </div>
              <Button onClick={() => void changeWizard(null, authorizationConnection.accountRef)}>{t('hermes.finishSetup')}</Button>
            </div> : <><p className="hermes-authorization-intro">{t('hermes.authorizeHint')}</p>
              <HermesConnectionDetails key={authorizationConnection.accountRef} {...connectionProps(authorizationConnection)} authorizationOnly />
              <footer className="hermes-editor-footer"><Button variant="ghost" size="sm" disabled={disabled} onClick={() => void changeWizard(null, authorizationConnection.accountRef)}>{t('hermes.authorizeLater')}</Button></footer>
            </>}
          </> : <p className="hermes-loading" role="status">{t('hermes.loading')}</p> : <>
            {editorSetup && setupStatusError && !manual && !setupRequestError && <p role="alert" className="hermes-alert" data-hermes-setup-error>{t(setupStatusError)}</p>}
            {platforms.length === 0 ? <div className="hermes-discovery"><p>{t(discoveryTransitioning ? 'hermes.loadingPlatforms' : 'hermes.noPlatforms')}</p>
              {status?.gateway.error && <p role="alert" className="hermes-error">{localizeHermesError(status.gateway.error, t)}</p>}
              <Button size="sm" disabled={disabled || discoveryTransitioning} onClick={() => void run('refreshPlatforms')}>{t('hermes.loadPlatforms')}</Button>
            </div> : !platform ? <HermesChannelPicker platforms={platforms} disabled={disabled || Boolean(setupConnecting)} onSelect={(id) => void changeWizard({ kind: 'add', platformId: id, manual: false })} /> : <>
              {manual ? <HermesChannelForm key={`new:${platform.id}`} platform={platform} disabled={disabled || Boolean(setupConnecting)} run={run} onSaved={(accountRef) => {
                setWizard((current) => current === wizard && accountRef ? { kind: 'authorize', accountRef } : current);
              }} onCancel={() => void changeWizard(null)} />
                : <HermesQrSetup platform={platform} setup={editorSetup} state={editorSetup ? setupState : undefined} disabled={disabled || discoveryTransitioning} onBegin={() => void run('beginSetup', { platform: platform.id })} onCancel={() => { if (editorSetup) void run('cancelSetup', { id: editorSetup.id }); }} />}
              {platform.qrSetup && <footer className="hermes-editor-footer"><Button size="sm" variant="ghost" disabled={disabled || setupConnecting} onClick={() => void changeWizard({ kind: 'add', platformId: platform.id, manual: !manual })}><span aria-hidden="true">{manual ? <QrCode /> : <KeyRound />}</span>{t(manual ? 'hermes.useScan' : 'hermes.manualConnect')}<ArrowRight aria-hidden="true" /></Button></footer>}
            </>}
          </>}
        </div>
      </section>
    </> : <>
      {!showSidebar && <header className="hermes-page-header">
        <div><h2>{t('hermes.title')}</h2><p>{t('hermes.subtitle')}</p></div>
        <div className="hermes-header-actions">
          <Button size="icon" variant="ghost" aria-label={t('hermes.refresh')} onClick={() => { setRequestError(null); setSetupRequestError(null); void refresh(); }}><RefreshCw className="h-4 w-4" /></Button>
          {runtimeAvailable && <Button ref={addButtonRef} data-hermes-add size="sm" disabled={disabled || installing || setupConnecting} onClick={() => void changeWizard({ kind: 'add', manual: false })}><Plus className="h-4 w-4" aria-hidden="true" />{t('hermes.addChannel')}</Button>}
        </div>
      </header>}
      {(requestError ?? readError) && <div role="alert" className="hermes-alert">{requestError ?? readError}</div>}
      {!status && <div className="hermes-loading" role="status"><span className="hermes-loading-line" aria-hidden="true" /><p>{t(readError ? 'hermes.statusUnavailable' : 'hermes.loading')}</p></div>}
      {status && <>
        {runtimeAvailable && connections.length === 0 && <div className="hermes-empty"><MessageCircle aria-hidden="true" /><h3>{t('hermes.noConnections')}</h3><p>{t('hermes.noConnectionsHint')}</p></div>}
      {(status.operations.length > 0 || status.deliveries.length > 0) && <section className="hermes-activity" aria-labelledby="hermes-activity-title">
        <div className="hermes-section-heading"><h3 id="hermes-activity-title">{t('hermes.activity')}</h3><Activity aria-hidden="true" /></div>
        <div className="hermes-activity-columns">
          {status.operations.length > 0 && <div><h4 className="hermes-caption">{t('hermes.operations')}</h4>{recentOperations.map((operation) => {
            const opBot = operation.botLabel && operation.botLabel === operation.platform ? platformDisplayName(operation.platform, operation.botLabel, t) : operation.botLabel;
            return <div key={operation.id} className="hermes-activity-row"><div className="min-w-0"><p className="hermes-activity-detail">{plainText(localizeOperationDetail(operation.detail, t))}</p><p className="hermes-activity-id" title={operation.runtimeId}>{[opBot, operation.sessionTitle, operation.runtimeId].filter(Boolean).join(' · ')}</p></div><span className="hermes-activity-state">{stateLabel(operation.state === 'running' ? 'started' : operation.state)}</span></div>;
          })}</div>}
          {status.deliveries.length > 0 && <div><h4 className="hermes-caption">{t('hermes.deliveries')}</h4>{recentDeliveries.map((delivery) => {
            const date = new Date(timestamp(delivery.createdAt));
            const delivBot = delivery.botLabel && delivery.botLabel === delivery.platform ? platformDisplayName(delivery.platform, delivery.botLabel, t) : delivery.botLabel;
            return <div key={delivery.id} className="hermes-activity-row"><div className="min-w-0"><p>{delivBot || t('hermes.chatNotification')}{Number.isFinite(date.getTime()) && <> · <time dateTime={date.toISOString()}>{date.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time></>}</p>{delivery.preview && <p className="hermes-activity-detail text-muted-foreground">{plainText(delivery.preview)}</p>}<p className="hermes-activity-id" title={delivery.id}>{delivery.id.length > 16 ? `…${delivery.id.slice(-8)}` : delivery.id}</p></div><div className="flex items-center gap-2 shrink-0"><span className="hermes-activity-state">{stateLabel(delivery.status)}</span>{delivery.retryable && <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" disabled={disabled} data-hermes-retry-delivery={delivery.id} onClick={() => void run('retryDelivery', { id: delivery.id })}>{t('hermes.retryDelivery')}</Button>}</div></div>;
          })}</div>}
        </div>
      </section>}
      <HermesRuntime installer={status.installer} runtimeAvailable={runtimeAvailable} installed={installed} installing={installing}
        installAccepted={installAccepted} cancelling={cancelling} hasActions={hasActions} activeConnection={activeConnection}
        setupActive={setupPending || Boolean(setupConnecting)} cancelDisabled={Boolean(busy && busy !== 'install')} run={run} stateLabel={stateLabel} />
      </>}
      {children}
    </>}
    </div></div>}
    {details && detailConnection && !wizard && (() => {
      const detailPlatform = platforms.find((item) => item.id === detailConnection.platform);
      // When gateway is offline, construct a degraded platform from the connection's saved field keys
      // so the edit form can still render. Fields inferred from configuredFields lack labels/required
      // metadata, but allow users to update values without waiting for the gateway to recover.
      const editPlatform: HermesPlatform | null = detailPlatform ?? (detailConnection.configuredFields.length > 0 ? {
        id: detailConnection.platform, label: platformDisplayName(detailConnection.platform, undefined, t),
        available: true, strictSend: true, fields: detailConnection.configuredFields.map((key) => ({
          key, label: key, secret: key.toLowerCase().includes('secret') || key.toLowerCase().includes('token'), required: false,
        })),
      } : null);
      return <HermesConnectionDrawer key={detailConnection.accountRef} accountRef={detailConnection.accountRef}
        title={connectionDisplayName(detailConnection, detailPlatform?.label, t)}
        description={t(details.editing ? 'hermes.editConnection' : 'hermes.connectionDetails')} onClose={() => setDetails(null)}>
        {details.editing ? <>
          {connectionRequestErrors[detailConnection.accountRef] && <p role="alert" className="hermes-alert">{connectionRequestErrors[detailConnection.accountRef]}</p>}
          {editPlatform ? <HermesChannelForm key={detailConnection.accountRef}
            platform={editPlatform} connection={detailConnection}
            disabled={disabled || Boolean(busyActions[`account:${detailConnection.accountRef}`])} run={run}
            onSaved={() => setDetails((current) => current === details ? { ...current, editing: false } : current)}
            onCancel={() => setDetails((current) => current ? { ...current, editing: false } : current)} />
            : <div className="hermes-discovery"><p role="status">{t('hermes.connectionSchemaUnavailable')}</p><Button size="sm" disabled={disabled || discoveryTransitioning} onClick={() => void run('refreshPlatforms')}>{t('hermes.loadPlatforms')}</Button></div>}
        </> : <HermesConnectionDetails {...connectionProps(detailConnection)} />}
      </HermesConnectionDrawer>;
    })()}
  </div>;
}
