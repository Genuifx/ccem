import { Fragment, type ReactNode } from 'react';

// Phones have no hover: a tooltip only ever shows up stuck after a tap (focus
// returns to the trigger when a menu closes). The H5 renders triggers as-is.
export const TooltipProvider = ({ children }: { children?: ReactNode }) => <Fragment>{children}</Fragment>;
export const Tooltip = ({ children }: { children?: ReactNode }) => <Fragment>{children}</Fragment>;
export const TooltipTrigger = ({ children }: { children?: ReactNode; asChild?: boolean }) => <Fragment>{children}</Fragment>;
export const TooltipContent = (_props: { children?: ReactNode; [key: string]: unknown }) => null;
