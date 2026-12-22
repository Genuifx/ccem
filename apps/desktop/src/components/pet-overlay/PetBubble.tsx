import { CheckCircle2, CircleAlert, Pause, X, XCircle } from '@/lib/lucide-react';
import type { PetNotificationItem } from '@/types/pet';
import './pet-bubble.css';

interface PetBubbleProps {
  item: PetNotificationItem;
  onDismiss: (item: PetNotificationItem) => void;
  onOpen: (item: PetNotificationItem) => void;
}

function StatusIcon({ tone }: { tone: PetNotificationItem['tone'] }) {
  switch (tone) {
    case 'attention':
      return <CircleAlert className="h-3.5 w-3.5" />;
    case 'failed':
      return <XCircle className="h-3.5 w-3.5" />;
    case 'interrupted':
      return <Pause className="h-3.5 w-3.5" />;
    case 'done':
      return <CheckCircle2 className="h-3.5 w-3.5" />;
    case 'running':
    default:
      return <span className="pet-bubble__pulse" />;
  }
}

// The outer box is what Rust hit-tests, so it must never move: the entrance and
// hover effects live on the inner surface only.
export function PetBubble({ item, onDismiss, onOpen }: PetBubbleProps) {
  return (
    <div data-pet-interactive="bubble" data-tone={item.tone} className="pet-bubble">
      <div className="pet-bubble__surface">
        <button type="button" onClick={() => onOpen(item)} className="pet-bubble__open">
          <span className="pet-bubble__status" aria-hidden="true">
            <StatusIcon tone={item.tone} />
          </span>
          <span className="pet-bubble__text">
            <span className="pet-bubble__title">{item.title}</span>
            <span className="pet-bubble__message">{item.message}</span>
          </span>
        </button>
        <button
          type="button"
          data-pet-interactive="bubble-dismiss"
          aria-label="关闭气泡"
          className="pet-bubble__dismiss"
          onClick={(event) => {
            event.stopPropagation();
            onDismiss(item);
          }}
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
