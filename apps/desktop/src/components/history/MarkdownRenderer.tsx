import { Suspense, lazy, memo, useCallback, useEffect, useState } from 'react';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { invoke } from '@tauri-apps/api/core';
import type { WorkspaceMediaPreview } from '@/lib/tauri-ipc';
import { Check, Copy, Maximize2, X } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import { getPerformanceMode } from '@/lib/performance';
import { isMarkdownCodeBlock } from './markdownCodeBlocks';
import { PeleMermaidBlock } from './PeleMermaidBlock';
import { Dialog, DialogContent, DialogOverlay, DialogPortal } from '@/components/ui/dialog';
import { useWorkspaceFileLinks } from '@/components/workspace/WorkspaceFileLinkContext';
import { resolveWorkspaceDocumentLink, workspaceFileLinkPath } from '@/components/workspace/workspaceFileLinks';

function MarkdownLink({ href, children, className }: React.ComponentProps<'a'>) {
  const workspace = useWorkspaceFileLinks();
  const path = href ? workspaceFileLinkPath(href) : null;
  if (path && workspace) {
    return <a href={href} className={className} data-ccem-file-link onClick={(event) => {
      event.preventDefault();
      workspace.openFile(resolveWorkspaceDocumentLink(path, /^ccem-file:|^file:/i.test(href!) ? undefined : workspace.documentPath));
    }}>{children}</a>;
  }
  if (/^(?:ccem-file|file):/i.test(href ?? '')) return <span className={className}>{children}</span>;
  return <a href={href} target={href?.startsWith('#') ? undefined : '_blank'} rel="noopener noreferrer" className={className}>{children}</a>;
}

function workspaceMarkdownUrlTransform(url: string, key: string) {
  if (key === 'href' && workspaceFileLinkPath(url)) return url;
  if (key === 'src' && /^file:/i.test(url) && workspaceFileLinkPath(url)) return url;
  return defaultUrlTransform(url);
}

function WorkspaceMarkdownImage(props: React.ComponentProps<typeof MarkdownImage>) {
  const workspace = useWorkspaceFileLinks();
  const localPath = workspace?.workingDir && props.src ? workspaceFileLinkPath(props.src) : null;
  const path = localPath ? resolveWorkspaceDocumentLink(localPath, workspace?.documentPath) : null;
  const [preview, setPreview] = useState<{ path: string; root: string; src: string | null } | null>(null);
  const root = workspace?.workingDir;
  useEffect(() => {
    if (!path || !root) return;
    let cancelled = false;
    void invoke<WorkspaceMediaPreview>('get_workspace_media_preview', { workingDir: root, filePath: path })
      .then((result) => { if (!cancelled) setPreview({ path, root, src: result.kind === 'image' ? result.data_url ?? null : null }); })
      .catch(() => { if (!cancelled) setPreview({ path, root, src: null }); });
    return () => { cancelled = true; };
  }, [path, root]);
  if (!path) return <MarkdownImage {...props} />;
  if (!preview || preview.path !== path || preview.root !== root || !preview.src) return <span className="text-xs text-muted-foreground">{props.alt || localPath}</span>;
  return <MarkdownImage {...props} src={preview.src} />;
}

interface MarkdownRendererProps {
  content: string;
  className?: string;
  /** "user" adapts colors for the blue user bubble background */
  variant?: 'default' | 'user';
  /** "reading" is tuned for workspace long-form reading surfaces */
  codeTone?: 'default' | 'reading';
}
interface CodeHighlighterProps {
  code: string;
  language: string;
  codeTone: NonNullable<MarkdownRendererProps['codeTone']>;
}

/**
 * Shared metrics between the PlainCodeBlock fallback and the lazy highlighter
 * themes. Every value the swap changes (padding, font, size, line height) must
 * come from here: when the Suspense fallback and the highlighted node disagree,
 * the swap itself shifts block heights and jars the transcript scroll.
 */
const CODE_BLOCK_METRICS = {
  default: { padding: '0.75rem 1rem', fontSize: '0.75rem', lineHeight: '1.6' },
  reading: { padding: '0.875rem 1rem', fontSize: '0.78125rem', lineHeight: '1.65' },
} as const;
/** Matches the app's Tailwind `font-mono` stack (tailwind.config.js). */
const CODE_FONT_FAMILY = "'JetBrains Mono', 'SF Mono', 'Cascadia Code', monospace";

let syntaxLanguagesRegistered = false;

const LazyCodeHighlighter = lazy(async () => {
  const [
    { default: SyntaxHighlighter },
    { default: oneDark },
    { default: coldarkCold },
    { default: bash },
    { default: diff },
    { default: go },
    { default: javascript },
    { default: json },
    { default: markdown },
    { default: python },
    { default: rust },
    { default: sql },
    { default: tsx },
    { default: typescript },
    { default: yaml },
  ] = await Promise.all([
    import('react-syntax-highlighter/dist/esm/prism-light'),
    import('react-syntax-highlighter/dist/esm/styles/prism/one-dark'),
    import('react-syntax-highlighter/dist/esm/styles/prism/coldark-cold'),
    import('react-syntax-highlighter/dist/esm/languages/prism/bash'),
    import('react-syntax-highlighter/dist/esm/languages/prism/diff'),
    import('react-syntax-highlighter/dist/esm/languages/prism/go'),
    import('react-syntax-highlighter/dist/esm/languages/prism/javascript'),
    import('react-syntax-highlighter/dist/esm/languages/prism/json'),
    import('react-syntax-highlighter/dist/esm/languages/prism/markdown'),
    import('react-syntax-highlighter/dist/esm/languages/prism/python'),
    import('react-syntax-highlighter/dist/esm/languages/prism/rust'),
    import('react-syntax-highlighter/dist/esm/languages/prism/sql'),
    import('react-syntax-highlighter/dist/esm/languages/prism/tsx'),
    import('react-syntax-highlighter/dist/esm/languages/prism/typescript'),
    import('react-syntax-highlighter/dist/esm/languages/prism/yaml'),
  ]);

  if (!syntaxLanguagesRegistered) {
    const registeredLanguages: Array<[string, unknown]> = [
      ['bash', bash],
      ['sh', bash],
      ['shell', bash],
      ['diff', diff],
      ['go', go],
      ['javascript', javascript],
      ['js', javascript],
      ['json', json],
      ['markdown', markdown],
      ['md', markdown],
      ['python', python],
      ['py', python],
      ['rust', rust],
      ['rs', rust],
      ['sql', sql],
      ['typescript', typescript],
      ['ts', typescript],
      ['tsx', tsx],
      ['yaml', yaml],
      ['yml', yaml],
    ];

    for (const [name, language] of registeredLanguages) {
      SyntaxHighlighter.registerLanguage(name, language as never);
    }

    syntaxLanguagesRegistered = true;
  }

  const defaultCodeTheme = {
    ...oneDark,
    'pre[class*="language-"]': {
      ...oneDark['pre[class*="language-"]'],
      background: 'transparent',
      margin: 0,
      fontFamily: CODE_FONT_FAMILY,
      padding: CODE_BLOCK_METRICS.default.padding,
      fontSize: CODE_BLOCK_METRICS.default.fontSize,
      lineHeight: CODE_BLOCK_METRICS.default.lineHeight,
    },
    'code[class*="language-"]': {
      ...oneDark['code[class*="language-"]'],
      background: 'transparent',
      fontFamily: CODE_FONT_FAMILY,
      fontSize: CODE_BLOCK_METRICS.default.fontSize,
    },
  };

  const readingCodeTheme = {
    ...coldarkCold,
    'pre[class*="language-"]': {
      ...coldarkCold['pre[class*="language-"]'],
      background: 'transparent',
      color: 'var(--workspace-reading-code-text)',
      margin: 0,
      fontFamily: CODE_FONT_FAMILY,
      padding: CODE_BLOCK_METRICS.reading.padding,
      fontSize: CODE_BLOCK_METRICS.reading.fontSize,
      lineHeight: CODE_BLOCK_METRICS.reading.lineHeight,
    },
    'code[class*="language-"]': {
      ...coldarkCold['code[class*="language-"]'],
      background: 'transparent',
      color: 'var(--workspace-reading-code-text)',
      fontFamily: CODE_FONT_FAMILY,
      fontSize: CODE_BLOCK_METRICS.reading.fontSize,
    },
    comment: {
      ...coldarkCold.comment,
      color: 'var(--workspace-reading-code-comment)',
    },
    prolog: {
      ...coldarkCold.prolog,
      color: 'var(--workspace-reading-code-comment)',
    },
    doctype: {
      ...coldarkCold.doctype,
      color: 'var(--workspace-reading-code-comment)',
    },
    cdata: {
      ...coldarkCold.cdata,
      color: 'var(--workspace-reading-code-comment)',
    },
    keyword: {
      ...coldarkCold.keyword,
      color: 'var(--workspace-reading-code-keyword)',
    },
    operator: {
      ...coldarkCold.operator,
      color: 'var(--workspace-reading-code-keyword)',
    },
    string: {
      ...coldarkCold.string,
      color: 'var(--workspace-reading-code-string)',
    },
    char: {
      ...coldarkCold.char,
      color: 'var(--workspace-reading-code-string)',
    },
    'attr-value': {
      ...coldarkCold['attr-value'],
      color: 'var(--workspace-reading-code-string)',
    },
    function: {
      ...coldarkCold.function,
      color: 'var(--workspace-reading-code-function)',
    },
    number: {
      ...coldarkCold.number,
      color: 'var(--workspace-reading-code-number)',
    },
    boolean: {
      ...coldarkCold.boolean,
      color: 'var(--workspace-reading-code-number)',
    },
    constant: {
      ...coldarkCold.constant,
      color: 'var(--workspace-reading-code-number)',
    },
    property: {
      ...coldarkCold.property,
      color: 'var(--workspace-reading-code-property)',
    },
    variable: {
      ...coldarkCold.variable,
      color: 'var(--workspace-reading-code-property)',
    },
    punctuation: {
      ...coldarkCold.punctuation,
      color: 'var(--workspace-reading-code-punctuation)',
    },
  };

  const CodeHighlighter = memo(function CodeHighlighter({ code, language, codeTone }: CodeHighlighterProps) {
    return (
      <SyntaxHighlighter
        style={codeTone === 'reading' ? readingCodeTheme : defaultCodeTheme}
        language={language}
        PreTag="div"
      >
        {code}
      </SyntaxHighlighter>
    );
  });

  return { default: CodeHighlighter };
});

function CopyButton({ text, dark = false }: { text: string; dark?: boolean }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, [text]);

  return (
    <button
      onClick={handleCopy}
      className={cn(
        'flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] transition-colors',
        dark
          ? 'text-white/40 hover:text-white/70 hover:bg-white/[0.06]'
          : 'text-muted-foreground/60 hover:text-muted-foreground hover:bg-muted/50'
      )}
      aria-label={copied ? t('history.copied') : t('history.copyCode')}
    >
      {copied ? (
        <>
          <Check className="w-3 h-3" />
          {t('history.copied')}
        </>
      ) : (
        <>
          <Copy className="w-3 h-3" />
          {t('history.copyCode')}
        </>
      )}
    </button>
  );
}

function PlainCodeBlock({
  code,
  codeTone,
}: {
  code: string;
  codeTone: NonNullable<MarkdownRendererProps['codeTone']>;
}) {
  const metrics = CODE_BLOCK_METRICS[codeTone];
  return (
    <pre
      className={cn(
        'overflow-x-auto font-mono',
        codeTone === 'reading'
          ? 'text-[color:var(--workspace-reading-code-text)]'
          : 'text-white/85'
      )}
      style={{
        padding: metrics.padding,
        fontSize: metrics.fontSize,
        lineHeight: metrics.lineHeight,
      }}
    >
      <code>{code}</code>
    </pre>
  );
}

const CodeBlockFrame = memo(function CodeBlockFrame({
  language,
  code,
  children,
  codeTone,
}: {
  language: string;
  code: string;
  children: React.ReactNode;
  codeTone: NonNullable<MarkdownRendererProps['codeTone']>;
}) {
  const isReading = codeTone === 'reading';

  return (
    <div
      className={cn(
        'my-3 overflow-hidden rounded-xl border',
        isReading ? 'shadow-[0_1px_2px_rgb(15_23_42/0.04)]' : 'border-[#1e1e2e]/50 bg-[#1e1e2e]'
      )}
      style={isReading ? {
        background: 'var(--workspace-reading-code-bg)',
        borderColor: 'var(--workspace-reading-code-border)',
      } : undefined}
    >
      <div
        className={cn(
          'flex items-center justify-between border-b px-3 py-1.5',
          !isReading && 'border-white/[0.06]'
        )}
        style={isReading ? {
          background: 'var(--workspace-reading-code-header-bg)',
          borderColor: 'var(--workspace-reading-code-header-border)',
        } : undefined}
      >
        <span
          className={cn(
            'text-[10.5px] font-mono uppercase tracking-wider',
            !isReading && 'text-white/30'
          )}
          style={isReading ? { color: 'var(--workspace-reading-code-label)' } : undefined}
        >
          {language}
        </span>
        <CopyButton text={code} dark={!isReading} />
      </div>
      {children}
    </div>
  );
});

const MemoizedCodeBlock = memo(function MemoizedCodeBlock({
  language,
  code,
  codeTone,
  shouldReduceCodeRendering,
}: {
  language: string;
  code: string;
  codeTone: NonNullable<MarkdownRendererProps['codeTone']>;
  shouldReduceCodeRendering: boolean;
}) {
  return (
    <CodeBlockFrame language={language} code={code} codeTone={codeTone}>
      {shouldReduceCodeRendering || language === 'text' ? (
        <PlainCodeBlock code={code} codeTone={codeTone} />
      ) : (
        <Suspense fallback={<PlainCodeBlock code={code} codeTone={codeTone} />}>
          <LazyCodeHighlighter code={code} language={language} codeTone={codeTone} />
        </Suspense>
      )}
    </CodeBlockFrame>
  );
});

function MarkdownImage({
  src,
  alt,
  width,
  height,
  isUser,
}: {
  src?: string;
  alt?: string;
  width?: number | string;
  height?: number | string;
  isUser: boolean;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  // Markdown images carry no intrinsic size until loaded; without a reserved
  // box the load event changes layout height under the reader. When the
  // markdown supplies width/height the browser reserves the aspect ratio
  // itself; otherwise a fixed placeholder box is held until `onLoad`.
  const hasIntrinsicSize = Boolean(width && height);
  const [loaded, setLoaded] = useState(false);
  // Streaming content can swap the image at the same component position; the
  // load state belongs to the current src, not to the component instance.
  useEffect(() => {
    setLoaded(false);
  }, [src]);
  const reservePlaceholder = !loaded && !hasIntrinsicSize;

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!src) return null;

  const ariaLabel = alt || t('workspace.markdownImageClickToExpand');

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={ariaLabel}
        className={cn(
          'group relative my-2 inline-flex items-center justify-center overflow-hidden rounded-lg border transition',
          isUser
            ? 'border-white/20 hover:border-white/40'
            : 'border-border/40 hover:border-border/70',
          reservePlaceholder && 'h-[150px] w-[min(100%,320px)]',
        )}
      >
        <img
          src={src}
          alt={alt || ''}
          width={width}
          height={height}
          loading="lazy"
          onLoad={() => setLoaded(true)}
          onError={() => setLoaded(true)}
          className={cn(
            'block max-h-[300px] max-w-full object-contain transition group-hover:scale-[1.01]',
            reservePlaceholder && 'invisible',
          )}
        />
        <span className="pointer-events-none absolute bottom-1.5 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-md bg-black/55 text-white/85 opacity-0 backdrop-blur-sm transition group-hover:opacity-100">
          <Maximize2 className="h-3 w-3" />
        </span>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPortal>
          <DialogOverlay />
          <DialogContent
            showCloseButton={false}
            className="max-h-[92vh] max-w-[92vw] gap-0 overflow-hidden rounded-xl border-none bg-transparent p-0 shadow-black/40 shadow-2xl sm:max-h-[92vh] sm:max-w-[92vw]"
          >
            <img
              src={src}
              alt={alt || ''}
              className="block max-h-[88vh] max-w-[88vw] rounded-xl object-contain"
            />
            <button
              type="button"
              aria-label={t('workspace.imageLightboxClose')}
              onClick={() => setOpen(false)}
              className="absolute right-3 top-3 z-20 flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white/85 backdrop-blur-sm transition hover:bg-black/65 hover:text-white focus:outline-none focus:ring-2 focus:ring-white/40"
            >
              <X className="h-4 w-4" />
            </button>
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </>
  );
}

/**
 * Component map for react-markdown, memoized by the stable inputs it closes
 * over. Rebuilding the map per render handed react-markdown a fresh set of
 * inline function components, and swapping a component TYPE at the same
 * position remounts the subtree (React's preserving-and-resetting-state
 * rule): during streaming, every content delta replaced code/img/p nodes,
 * losing their DOM identity, internal state and selection. The cache keys are
 * primitives, so identical contexts reuse the exact same component types and
 * streaming deltas reconcile in place instead of remounting.
 */
const markdownComponentsCache = new Map<string, Components>();

const REMARK_PLUGINS = [remarkGfm];

// WebKit can lay out the last line of a very long unbroken token outside
// the viewport even with overflow-wrap: break-word. Add soft break points
// after markdown parsing, without inserting characters into copied text.
function wrapLongTokens(children: React.ReactNode): React.ReactNode {
  if (Array.isArray(children)) return children.map(wrapLongTokens);
  const chunkSize = 2048;
  if (typeof children !== 'string' || children.length <= chunkSize) return children;

  const parts: React.ReactNode[] = [];
  let start = 0;
  for (const match of children.matchAll(/[!-~]+/g)) {
    const end = match.index + match[0].length;
    for (let at = match.index + chunkSize; at < end; at += chunkSize) {
      parts.push(children.slice(start, at), <wbr key={at} />);
      start = at;
    }
  }
  if (start === 0) return children;
  parts.push(children.slice(start));
  return parts;
}

function getMarkdownComponents(
  variant: NonNullable<MarkdownRendererProps['variant']>,
  codeTone: NonNullable<MarkdownRendererProps['codeTone']>,
  shouldReduceCodeRendering: boolean,
): Components {
  const cacheKey = `${variant}|${codeTone}|${shouldReduceCodeRendering}`;
  const cached = markdownComponentsCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const isUser = variant === 'user';
  const isReadingCode = codeTone === 'reading';
  const components: Components = {
          // Headings
          h1: ({ children }) => (
            <h1 className={cn(
              'text-[19px] font-semibold tracking-[-0.015em] leading-[1.35] mt-6 mb-2.5 first:mt-0',
              isUser ? 'text-inherit' : 'text-foreground pb-1.5 border-b border-border/50'
            )}>{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className={cn('text-[16.5px] font-semibold tracking-[-0.01em] leading-[1.4] mt-5 mb-2 first:mt-0', isUser ? 'text-inherit' : 'text-foreground')}>{children}</h2>
          ),
          h3: ({ children }) => (
            <h3 className={cn('text-[14.5px] font-semibold leading-[1.45] mt-4 mb-1.5 first:mt-0', isUser ? 'text-inherit' : 'text-foreground')}>{children}</h3>
          ),
          h4: ({ children }) => (
            <h4 className={cn('text-[13.5px] font-semibold leading-[1.5] mt-3 mb-1 first:mt-0', isUser ? 'text-inherit' : 'text-foreground')}>{children}</h4>
          ),

          // Paragraph
          p: ({ children }) => (
            <p className="break-words text-[14px] leading-[1.75] mb-3 last:mb-0">{wrapLongTokens(children)}</p>
          ),

          // Lists — font-relative `em` padding scales with WebKit pageZoom/CSS zoom
          // (unlike `rem`, which stays at root 16px while `14px` list markers scale up
          // and clip against `.workspace-msg-virtualized`'s `contain: layout paint`).
          ul: ({ children }) => (
            <ul className="pl-[1.625em] list-disc text-[14px] leading-[1.75] mb-3 last:mb-0 space-y-1 [&_ul]:mt-1 [&_ol]:mt-1 [&_ul]:mb-0 [&_ol]:mb-0">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="pl-[2em] list-decimal text-[14px] leading-[1.75] mb-3 last:mb-0 space-y-1 [&_ul]:mt-1 [&_ol]:mt-1 [&_ul]:mb-0 [&_ol]:mb-0">{children}</ol>
          ),
          li: ({ children }) => (
            <li className="break-words text-[14px] leading-[1.75]">{wrapLongTokens(children)}</li>
          ),

          // Links
          a: ({ href, children }) => (
            <MarkdownLink
              href={href}
              className={cn(
                'break-words underline-offset-2',
                isUser ? 'text-white/90' : 'text-primary hover:underline'
              )}
            >
              {children}
            </MarkdownLink>
          ),

          // Blockquote
          blockquote: ({ children }) => (
            <blockquote className={cn(
              'my-3 rounded-r-lg border-l-[3px] py-1.5 pl-4 pr-3',
              isUser ? 'border-white/40 text-white/80' : 'border-primary/35 bg-muted/30 text-muted-foreground'
            )}>
              {children}
            </blockquote>
          ),

          // Horizontal rule
          hr: () => <hr className="border-border/60 my-5" />,

          // Strong / emphasis
          strong: ({ children }) => (
            <strong className={cn('font-semibold', isUser ? 'text-inherit' : 'text-foreground')}>{children}</strong>
          ),
          em: ({ children }) => (
            <em className="italic">{children}</em>
          ),

          // Code — inline, Mermaid diagrams (Pele), and fenced blocks
          code: ({ className: codeClassName, children }) => {
            const match = /language-([^\s]+)/.exec(codeClassName || '');
            const rawCodeString = String(children);
            const codeString = rawCodeString.replace(/\n$/, '');
            const isBlock = isMarkdownCodeBlock(codeClassName, rawCodeString);

            if (isBlock) {
              const language = match?.[1] || 'text';
              if (language.toLowerCase() === 'mermaid') {
                return <PeleMermaidBlock code={codeString} codeTone={codeTone} />;
              }
              return (
                <MemoizedCodeBlock
                  language={language}
                  code={codeString}
                  codeTone={codeTone}
                  shouldReduceCodeRendering={shouldReduceCodeRendering}
                />
              );
            }

            // Inline code
            return (
              <code className={cn(
                'box-decoration-clone break-words rounded-[5px] px-1.5 py-[0.125rem] text-[12.5px] font-mono leading-[1.55]',
                isUser
                  ? 'bg-white/20 text-inherit'
                  : isReadingCode
                    ? 'border border-[color:var(--workspace-reading-inline-border)] bg-[var(--workspace-reading-inline-bg)] text-[color:var(--workspace-reading-inline-text)]'
                    : 'bg-muted text-primary'
              )}>
                {children}
              </code>
            );
          },

          // Pre — delegate to code component for fenced blocks
          pre: ({ children }) => <>{children}</>,

          // Table
          table: ({ children }) => (
            <div className="my-3 overflow-x-auto rounded-xl border border-border/75 bg-background/40">
              <table className="w-full border-collapse text-[13px] leading-[1.65] [&_tbody_tr:last-child_td]:border-b-0 [&_tbody_tr]:transition-[background-color] [&_tbody_tr:hover]:bg-muted/25">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-muted/45">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="px-3.5 py-2 text-left text-[12px] font-semibold text-foreground/75 border-b border-border/75 whitespace-nowrap">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-3.5 py-2.5 align-top border-b border-border-subtle/75 text-foreground/90">{children}</td>
          ),

          // Task list items (GFM)
          input: ({ checked, ...props }) => (
            <input
              {...props}
              checked={checked}
              disabled
              type="checkbox"
              className="mr-1.5 accent-primary"
            />
          ),

          // Delete (strikethrough)
          del: ({ children }) => (
            <del className="text-muted-foreground line-through">{children}</del>
          ),

          // Images — clickable to open lightbox
          img: ({ src, alt, width, height }) => (
            <WorkspaceMarkdownImage src={src} alt={alt} width={width} height={height} isUser={isUser} />
          ),
  };

  markdownComponentsCache.set(cacheKey, components);
  return components;
}

// Memoized on primitive props (content/className/variant/codeTone): when the
// surrounding transcript re-renders during streaming, unchanged message bodies
// skip react-markdown entirely so their DOM text nodes — and any user
// selection anchored to them — survive.
export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  className,
  variant = 'default',
  codeTone = 'default',
}: MarkdownRendererProps) {
  const shouldReduceCodeRendering = getPerformanceMode() === 'reduced';
  const components = getMarkdownComponents(variant, codeTone, shouldReduceCodeRendering);
  return (
    <div className={cn('markdown-content', className)}>
      <Markdown
        remarkPlugins={REMARK_PLUGINS}
        urlTransform={workspaceMarkdownUrlTransform}
        components={components}
      >
        {content}
      </Markdown>
    </div>
  );
});
