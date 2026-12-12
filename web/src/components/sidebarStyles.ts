/**
 * A row of the sidebar (a view, folder, label or the Import link); `active` marks the one in effect. On a touch screen
 * it is 44 px tall (M4): the drawer is a phone's only navigation.
 */
export const rowClass = (active: boolean) =>
  `flex min-w-0 items-center gap-2.5 rounded-lg ps-3 pe-2.5 py-1.5 text-sm pointer-coarse:min-h-11 ${
    active ? 'bg-accent/12 font-semibold text-accent' : 'text-fg/75 hover:bg-raised hover:text-fg'
  }`;

/** The number at the end of a row. */
export const countClass = 'ms-auto shrink-0 text-xs font-normal tabular-nums text-muted';
