import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Alert02Icon, CheckmarkCircle02Icon, Loading03Icon } from '@hugeicons/core-free-icons';
import type { ConversationContentBlock, ConversationMessageData } from '@/features/conversations/types';
import { Icon } from './Icon';
import { t } from '../lib/i18n';
import { cn } from '../lib/utils';

// Agent and tool output is untrusted: react-markdown never renders raw HTML
// (no rehype-raw) and its default urlTransform drops javascript: links.
const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-sm max-w-none break-words leading-relaxed [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2 [&_pre_code]:bg-transparent [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1.5 [&_a]:text-primary [&_a]:underline">
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{text}</ReactMarkdown>
    </div>
  );
});

const blocksOf = (message: ConversationMessageData): ConversationContentBlock[] => {
  const { content } = message;
  if (!content) return [];
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content : [content];
};

const inputSummary = (input: unknown) => {
  if (!input || typeof input !== 'object') return '';
  const record = input as Record<string, unknown>;
  const preferred = record.summary ?? record.command ?? record.file_path ?? record.path ?? record.pattern ?? record.url ?? record.description;
  const text = typeof preferred === 'string' ? preferred : JSON.stringify(input);
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
};

function ToolRow({ block }: { block: ConversationContentBlock }) {
  const done = block._result !== undefined;
  const failed = Boolean(block._resultError);
  return (
    <div className="my-1 flex items-start gap-2 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1.5 text-xs">
      <Icon
        icon={failed ? Alert02Icon : done ? CheckmarkCircle02Icon : Loading03Icon}
        size={14}
        className={cn('mt-0.5 shrink-0', failed ? 'text-destructive' : done ? 'text-success' : 'animate-spin text-muted-foreground')}
      />
      <div className="min-w-0">
        <span className="font-medium">{block.name}</span>
        <span className="ml-1.5 break-all text-muted-foreground">{inputSummary(block.input)}</span>
      </div>
    </div>
  );
}

const messageText = (message: ConversationMessageData) =>
  blocksOf(message).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n');

export const Transcript = memo(function Transcript({ messages, processing }: { messages: ConversationMessageData[]; processing: boolean }) {
  return (
    <div className="space-y-3 px-3 py-3" data-testid="transcript">
      {messages.map((message, index) => {
        const key = message.uuid ?? `m-${index}`;
        if (message.msgType === 'user') {
          return (
            <div key={key} className="flex justify-end" data-testid="msg-user">
              <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-[15px] text-primary-foreground">
                {message.remoteOrigin ? <div className="mb-0.5 text-[11px] opacity-75">{message.remoteOrigin}</div> : null}
                {messageText(message)}
              </div>
            </div>
          );
        }
        if (message.msgType === 'assistant') {
          const blocks = blocksOf(message);
          if (!blocks.some((b) => b.type === 'text' || b.type === 'tool_use')) return null;
          return (
            <div key={key} className="text-[15px]" data-testid="msg-assistant">
              {blocks.map((block, blockIndex) => {
                if (block.type === 'text' && block.text?.trim()) {
                  if (block.text.startsWith('__ccem_')) return null;
                  return <Markdown key={blockIndex} text={block.text} />;
                }
                if (block.type === 'tool_use') return <ToolRow key={blockIndex} block={block} />;
                return null;
              })}
            </div>
          );
        }
        return null;
      })}
      {processing ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Icon icon={Loading03Icon} size={14} className="animate-spin" />
          {t('thinking')}
        </div>
      ) : null}
    </div>
  );
});
