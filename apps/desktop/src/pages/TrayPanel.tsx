import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { LeadAvatar } from '@/components/lead/LeadAvatar';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ArrowUp, Check, ChevronDown, ChevronRight, ChevronsUpDown, FolderClosed, Pause, X } from '@/lib/lucide-react';
import {
  age, moveSelection, resolveTarget,
  type TrayAction, type TrayAsk, type TrayLead, type TrayMessage, type TraySession, type TraySessionState,
  type TraySnapshot, type TrayTarget, type TrayUsage,
} from '@/lib/trayPanel';
import { formatTokens } from '@/lib/utils';
import { LocaleProvider, useLocale } from '@/locales';
import './TrayPanel.css';

const COLLAPSED_COUNT = 5;
const TARGET_KEY = 'ccem-tray-target';
const EMPTY: TraySnapshot = { theme: 'system', english: false, leads: [], sessions: [], projects: [] };

function perform(action: TrayAction) {
  void invoke('tray_panel_action', { action }).catch((error) => console.error('Tray action failed:', error));
}

function applyTheme(theme: string) {
  const light = theme === 'light'
    || (theme !== 'dark' && !window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('light', light);
}

function readTarget(): TrayTarget | null {
  try {
    return JSON.parse(localStorage.getItem(TARGET_KEY) ?? 'null');
  } catch {
    return null;
  }
}

type Phase = { kind: 'idle' | 'sending' | 'sent' } | { kind: 'failed'; error: string };

function Panel() {
  const { t, hydratePersistedLanguage, captureLanguageHydration } = useLocale();
  const [snapshot, setSnapshot] = useState<TraySnapshot | null>(null);
  const [usage, setUsage] = useState<TrayUsage | null>(null);
  const [presented, setPresented] = useState(false);
  const [draft, setDraft] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [saved, setSaved] = useState(readTarget);
  const [selection, setSelection] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  /** Ask id -> the option on its way. */
  const [answering, setAnswering] = useState<Record<string, string>>({});
  const [askError, setAskError] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(new Map<string, (error: string | null) => void>());

  const { leads, sessions, projects, english } = snapshot ?? EMPTY;
  const target = resolveTarget(saved, snapshot ?? EMPTY);
  const targetLead = target?.kind === 'lead' ? leads.find((lead) => lead.id === target.id) : undefined;
  const targetProject = target?.kind === 'project'
    ? projects.find((project) => project.path === target.id)
    : undefined;
  const visible = expanded ? sessions : sessions.slice(0, COLLAPSED_COUNT);

  useEffect(() => {
    let disposed = false;
    const stops = [
      listen<TrayMessage>('tray-panel', ({ payload }) => {
        if (payload.snapshot) {
          applyTheme(payload.snapshot.theme);
          setSnapshot(payload.snapshot);
        }
        if (payload.usage) setUsage(payload.usage);
        if (payload.result) {
          pending.current.get(payload.result.token)?.(payload.result.error);
          pending.current.delete(payload.result.token);
        }
      }),
      listen<boolean>('tray-presented', ({ payload }) => {
        setPresented(payload);
        if (payload) {
          inputRef.current?.focus();
        } else {
          setSelection(null);
        }
      }),
    ];
    void Promise.all(stops).then(() => {
      if (!disposed) perform({ type: 'opened' });
    });
    return () => {
      disposed = true;
      stops.forEach((stop) => void stop.then((unlisten) => unlisten()));
    };
  }, []);

  const loaded = snapshot !== null;
  useEffect(() => {
    if (!loaded) return;
    hydratePersistedLanguage(english ? 'en' : 'zh', captureLanguageHydration());
  }, [loaded, english, hydratePersistedLanguage, captureLanguageHydration]);

  // A text field that grows with its text, up to five lines.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = '0';
    input.style.height = `${Math.min(input.scrollHeight, 100)}px`;
  }, [draft]);

  const reported = useRef(0);
  const reportHeight = useCallback(async () => {
    const height = Math.ceil(contentRef.current?.getBoundingClientRect().height ?? 0);
    if (!height || height === reported.current) return;
    reported.current = height;
    try {
      await invoke('resize_tray_cockpit', { panelHeight: height });
    } catch (error) {
      console.error('Tray resize failed:', error);
    }
  }, []);

  // The window is exactly as tall as the content. Measured after every render,
  // because a hidden window runs no resize observer and would open too short.
  useLayoutEffect(() => {
    if (loaded) void reportHeight();
  });

  useEffect(() => {
    if (!loaded || !contentRef.current) return undefined;
    void reportHeight().then(() => emit('tray-cockpit-ready'));
    const observer = new ResizeObserver(() => void reportHeight());
    observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [loaded, reportHeight]);

  useEffect(() => {
    if (phase.kind !== 'sent') return undefined;
    const timer = setTimeout(() => setPhase({ kind: 'idle' }), 1600);
    return () => clearTimeout(timer);
  }, [phase]);

  /** Runs an action whose outcome comes back in a later message. */
  const request = useCallback(
    (action: { type: 'sendLead' | 'startSession' | 'answerAsk'; id: string; text: string }) =>
      new Promise<string | null>((resolve) => {
        const token = crypto.randomUUID();
        pending.current.set(token, resolve);
        perform({ ...action, token });
      }),
    [],
  );

  const send = async () => {
    const text = draft.trim();
    if (!text || phase.kind === 'sending' || !target) return;
    // The field stays usable for the next message while this one is sent.
    setDraft('');
    setPhase({ kind: 'sending' });
    const error = await request({ type: target.kind === 'lead' ? 'sendLead' : 'startSession', id: target.id, text });
    if (error) {
      setDraft((current) => (current ? `${text}\n${current}` : text));
      setPhase({ kind: 'failed', error });
    } else {
      setPhase({ kind: 'sent' });
    }
  };

  const answer = async (ask: TrayAsk, option: string) => {
    if (answering[ask.id]) return;
    setAskError(null);
    setAnswering((current) => ({ ...current, [ask.id]: option }));
    setAskError(await request({ type: 'answerAsk', id: ask.id, text: option }));
    setAnswering(({ [ask.id]: _, ...rest }) => rest);
  };

  const pick = (next: TrayTarget) => {
    setSaved(next);
    localStorage.setItem(TARGET_KEY, JSON.stringify(next));
    setPhase((current) => (current.kind === 'failed' ? { kind: 'idle' } : current));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) perform({ type: 'close' });
  };

  const onInputKeyDown = (event: KeyboardEvent) => {
    // Enter and the arrows belong to the input method while it is composing.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (selection) perform({ type: 'openSession', id: selection });
      else void send();
    } else if (!draft && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const ids = visible.map((session) => session.id);
      setSelection(moveSelection(ids, selection, event.key === 'ArrowDown' ? 1 : -1));
    }
  };

  const asks = leads.flatMap((lead) => lead.asks.map((ask) => ({ lead, ask }))).slice(0, 3);
  const running = sessions.filter(({ state }) => state === 'running' || state === 'starting').length;
  const placeholder = targetLead
    ? t('trayPanel.messageLead', { name: targetLead.name })
    : targetProject ? t('trayPanel.startIn') : '';

  return (
    <div className="tray-panel" data-presented={presented} onKeyDown={onKeyDown}>
      <div ref={contentRef} className="tray-content">
        <section className="tray-card tray-composer">
          <textarea
            ref={inputRef}
            rows={1}
            value={draft}
            placeholder={placeholder}
            aria-label={placeholder}
            onChange={(event) => {
              setDraft(event.target.value);
              setSelection(null);
            }}
            onKeyDown={onInputKeyDown}
          />
          <div className="tray-composer-bar">
            <DropdownMenu>
              <DropdownMenuTrigger className="tray-target">
                {targetLead
                  ? <LeadAvatar avatar={targetLead.avatar} className="tray-target-icon" />
                  : <FolderClosed className="tray-target-icon tray-target-folder" />}
                <span className="truncate">{targetLead?.name ?? targetProject?.name}</span>
                <ChevronsUpDown className="tray-target-chevron" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                collisionPadding={8}
                className="tray-menu"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  inputRef.current?.focus();
                }}
              >
                {leads.length > 0 && <DropdownMenuLabel>{t('trayPanel.leads')}</DropdownMenuLabel>}
                {leads.map((lead) => (
                  <DropdownMenuItem key={lead.id} onSelect={() => pick({ kind: 'lead', id: lead.id })}>
                    <LeadAvatar avatar={lead.avatar} className="tray-target-icon" />
                    <span className="truncate">{lead.name}</span>
                  </DropdownMenuItem>
                ))}
                {projects.length > 0 && <DropdownMenuLabel>{t('trayPanel.newSessionIn')}</DropdownMenuLabel>}
                {projects.map((project) => (
                  <DropdownMenuItem
                    key={project.path}
                    title={project.path}
                    onSelect={() => pick({ kind: 'project', id: project.path })}
                  >
                    <FolderClosed className="tray-target-icon tray-target-folder" />
                    <span className="truncate">{project.name}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {phase.kind === 'failed' && (
              <span className="tray-status tray-error tray-swap truncate" role="alert" title={phase.error}>{phase.error}</span>
            )}
            {phase.kind === 'sent' && (
              <span className="tray-status tray-swap" role="status">
                {t(target?.kind === 'project' ? 'trayPanel.started' : 'trayPanel.delivered')}
              </span>
            )}
            <button
              type="button"
              className="tray-send"
              data-active={Boolean(draft.trim()) || phase.kind === 'sending' || phase.kind === 'sent'}
              disabled={!draft.trim() || phase.kind === 'sending'}
              aria-label={t('trayPanel.send')}
              onClick={() => void send()}
            >
              <span key={phase.kind} className="tray-swap">
                {phase.kind === 'sending' ? <Arc /> : phase.kind === 'sent' ? <Check /> : <ArrowUp />}
              </span>
            </button>
          </div>
        </section>

        {asks.map(({ lead, ask }) => (
          <AskCard key={ask.id} lead={lead} ask={ask} picked={answering[ask.id]} onAnswer={answer} />
        ))}
        {askError && <p className="tray-error tray-ask-error" role="alert">{askError}</p>}

        <section>
          <Header title={t('trayPanel.sessions')} link={t('trayPanel.workspace')} tab="workspace">
            {running > 0 && <span className="tabular-nums">{t('trayPanel.running', { count: running })}</span>}
          </Header>
          {sessions.length === 0 && <p className="tray-empty">{t('trayPanel.noSessions')}</p>}
          <div
            className="tray-sessions"
            style={{ '--selected': visible.findIndex((session) => session.id === selection) } as CSSProperties}
            data-selected={visible.some((session) => session.id === selection)}
            onPointerLeave={() => setSelection(null)}
          >
            {visible.map((session) => (
              <SessionRow
                key={session.id}
                session={session}
                selected={session.id === selection}
                onSelect={() => setSelection(session.id)}
              />
            ))}
          </div>
          {sessions.length > COLLAPSED_COUNT && (
            <button type="button" className="tray-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? t('trayPanel.less') : t('trayPanel.more', { count: sessions.length - COLLAPSED_COUNT })}
              <ChevronDown />
            </button>
          )}
        </section>

        {usage && <UsageSection usage={usage} />}
      </div>
    </div>
  );
}

function Header({ title, link, tab, children }: { title: string; link: string; tab: string; children?: ReactNode }) {
  return (
    <header className="tray-header">
      <h2>{title}</h2>
      {children}
      <button type="button" onClick={() => perform({ type: 'openTab', id: tab })}>
        {link}
        <ChevronRight />
      </button>
    </header>
  );
}

function AskCard({ lead, ask, picked, onAnswer }: {
  lead: TrayLead;
  ask: TrayAsk;
  picked?: string;
  onAnswer: (ask: TrayAsk, option: string) => void;
}) {
  const { t } = useLocale();
  const open = () => perform({ type: 'openSession', id: ask.runtimeId });
  return (
    <section className="tray-card tray-ask tray-swap">
      <LeadAvatar avatar={lead.avatar} className="h-[26px] w-[26px]" label={lead.name} />
      <div className="min-w-0 flex-1">
        <button type="button" className="tray-ask-text" onClick={open}>
          <strong>{ask.title}</strong>
          {ask.body && <span>{ask.body}</span>}
        </button>
        <div className="tray-options">
          {ask.options.map((option) => (
            <button
              key={option}
              type="button"
              className="tray-option"
              title={option}
              data-dimmed={Boolean(picked) && picked !== option}
              disabled={Boolean(picked)}
              onClick={() => onAnswer(ask, option)}
            >
              {picked === option && <Arc />}
              <span className="truncate">{option}</span>
            </button>
          ))}
          {ask.options.length === 0 && (
            <button type="button" className="tray-option" onClick={open}>{t('trayPanel.reply')}</button>
          )}
        </div>
      </div>
    </section>
  );
}

const NEED_KEYS: Record<string, string> = { plan_review: 'needPlan', input_required: 'needInput' };

function sessionNote({ state, need }: TraySession): string | null {
  if (state === 'needsYou') return NEED_KEYS[need ?? ''] ?? 'needApproval';
  return state === 'starting' || state === 'interrupted' || state === 'failed' ? state : null;
}

function SessionRow({ session, selected, onSelect }: { session: TraySession; selected: boolean; onSelect: () => void }) {
  const { t } = useLocale();
  const ref = useRef<HTMLButtonElement>(null);
  const note = sessionNote(session);
  const [ageKey, count] = age(session.updatedAt, Date.now());
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  return (
    <button
      ref={ref}
      type="button"
      className="tray-session"
      onPointerMove={onSelect}
      onFocus={onSelect}
      onClick={() => perform({ type: 'openSession', id: session.id })}
    >
      <StateGlyph key={session.state} state={session.state} />
      <span className="min-w-0 flex-1">
        <span className="tray-session-title">{session.title}</span>
        <span className="tray-session-detail">
          <span className="truncate">{session.project}</span>
          {note && <span className="tray-note" data-state={session.state}>{t(`trayPanel.${note}`)}</span>}
        </span>
      </span>
      <time>{t(`trayPanel.${ageKey}`, { count })}</time>
    </button>
  );
}

function Arc() {
  return (
    <svg className="tray-arc" viewBox="0 0 14 14" aria-hidden="true">
      <circle cx="7" cy="7" r="5.5" />
      <circle cx="7" cy="7" r="5.5" pathLength="100" strokeDasharray="30 70" />
    </svg>
  );
}

/** State as a shape first, colour second. */
function StateGlyph({ state }: { state: TraySessionState }) {
  return (
    <span className="tray-glyph tray-swap" data-state={state} aria-hidden="true">
      {state === 'running' && <Arc />}
      {state === 'waiting' && <Check />}
      {state === 'interrupted' && <Pause />}
      {state === 'failed' && <X />}
    </span>
  );
}

function UsageSection({ usage }: { usage: TrayUsage }) {
  const { t } = useLocale();
  const [byDay, setByDay] = useState(false);
  const [hovered, setHovered] = useState<number | null>(null);
  const buckets = byDay ? usage.days : usage.hours;
  const shown = hovered === null ? undefined : buckets[hovered];
  const peak = useMemo(() => Math.max(1, ...buckets.map((bucket) => bucket.tokens)), [buckets]);

  const scrub = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const index = Math.floor(((event.clientX - box.left) / box.width) * buckets.length);
    setHovered(Math.min(Math.max(index, 0), buckets.length - 1));
  };

  return (
    <section className="tray-usage">
      <Header title={t('trayPanel.usage')} link={t('trayPanel.details')} tab="analytics" />
      <div className="tray-usage-body">
        <div className="tray-cost">
          <strong>{usage.incomplete && !shown ? '≥' : ''}${(shown ?? usage).cost.toFixed(2)}</strong>
          <span>{formatTokens((shown ?? usage).tokens)}</span>
          <span className="ml-auto">{shown?.label ?? t('trayPanel.today')}</span>
        </div>
        <div
          key={byDay ? 'days' : 'hours'}
          className="tray-bars"
          aria-hidden="true"
          onPointerMove={scrub}
          onPointerLeave={() => setHovered(null)}
        >
          {buckets.map((bucket, index) => (
            <i
              key={index}
              data-empty={bucket.tokens === 0}
              data-dimmed={hovered !== null && hovered !== index}
              style={{
                height: bucket.tokens > 0 ? Math.max(3, (36 * bucket.tokens) / peak) : 2,
                '--index': index,
              } as CSSProperties}
            />
          ))}
        </div>
        <footer className="tray-usage-footer">
          <span>{t('trayPanel.month', { cost: `$${usage.monthCost.toFixed(0)}` })}</span>
          <div className="tray-range" data-second={byDay}>
            <button type="button" aria-pressed={!byDay} onClick={() => setByDay(false)}>{t('trayPanel.last24h')}</button>
            <button type="button" aria-pressed={byDay} onClick={() => setByDay(true)}>{t('trayPanel.last14d')}</button>
          </div>
        </footer>
      </div>
    </section>
  );
}

/** The tray panel on Windows and macOS 13 or older; newer Macs have a native one. */
export function TrayPanel() {
  return (
    <LocaleProvider>
      <Panel />
    </LocaleProvider>
  );
}
