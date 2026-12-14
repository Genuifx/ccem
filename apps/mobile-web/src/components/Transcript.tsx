import { memo, useMemo, useRef } from 'react';
import type { ConversationMessageData } from '@/features/conversations/types';
import { stabilizeMessageRefs } from '@/components/workspace/workspaceEventTranscript';
import { WorkspaceTranscriptList } from '@/components/workspace/WorkspaceTranscriptList';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LocaleProvider } from '@/locales';

// The phone renders the exact desktop transcript (same bubbles, tool digests,
// markdown, thinking blocks, pending row) so a session reads the same on both.
// Desktop-only actions (fork, rewind, next-step buttons) are simply not passed.
export const Transcript = memo(function Transcript({ messages, processing }: { messages: ConversationMessageData[]; processing: boolean }) {
  const previous = useRef<ConversationMessageData[]>([]);
  const stable = useMemo(() => {
    const next = stabilizeMessageRefs(messages, previous.current);
    previous.current = next;
    return next;
  }, [messages]);
  return (
    <LocaleProvider>
      <TooltipProvider delayDuration={300}>
        <div className="px-3 py-3" data-testid="transcript">
          <WorkspaceTranscriptList messages={stable} isAwaitingResponse={processing} />
        </div>
      </TooltipProvider>
    </LocaleProvider>
  );
});
