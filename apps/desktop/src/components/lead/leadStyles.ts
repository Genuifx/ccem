/**
 * Shared looks for the lead popover, matching the composer's menus: neutral
 * hover fills instead of the ghost variant's white tint, which vanishes on a
 * light popover.
 */

/** A row of a lead menu: model options, project candidates. */
export const LEAD_MENU_ITEM = [
  'h-8 cursor-pointer gap-2.5 rounded-lg px-2 text-[12.5px] leading-none text-foreground/85',
  'hover:bg-foreground/[0.05] focus:bg-foreground/[0.05] data-[highlighted]:bg-foreground/[0.05]',
].join(' ');

/** The option a menu currently has picked. */
export const LEAD_MENU_ITEM_PICKED = [
  'bg-primary/[0.07] font-medium text-primary',
  'hover:bg-primary/[0.1] focus:bg-primary/[0.1] data-[highlighted]:bg-primary/[0.1]',
].join(' ');

/** Quiet text buttons: add, remove, revert. */
export const LEAD_QUIET_BUTTON = 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground';

/** Small caption over a popover section. */
export const LEAD_SECTION_TITLE = 'text-[11px] font-medium text-muted-foreground';
