import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { useNativeBrowserOverlayRef } from '@/lib/nativeBrowserOverlay';
import { Dialog, DialogOverlay, DialogPortal } from './dialog';

/** A dialog docked to the right edge. Shares Dialog's native-surface handling. */
const Sheet = Dialog;

const SheetContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & { closeLabel: string }
>(({ className, children, closeLabel, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay className="bg-black/40" />
    <DialogPrimitive.Content
      ref={useNativeBrowserOverlayRef(ref)}
      className={cn(
        'fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col border-l border-border/50 bg-popover text-popover-foreground shadow-dialog outline-none duration-200',
        'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right',
        className,
      )}
      {...props}
    >
      {children}
      <DialogPrimitive.Close className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <X className="h-4 w-4" />
        <span className="sr-only">{closeLabel}</span>
      </DialogPrimitive.Close>
    </DialogPrimitive.Content>
  </DialogPortal>
));
SheetContent.displayName = 'SheetContent';

export { Sheet, SheetContent };
