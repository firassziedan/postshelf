/** A row of the list is this tall (px) from `md` up: room for a 32×56 thumbnail. */
export const ROW_HEIGHT = 64;
/** And this tall below `md`, where the account and two lines of caption stack beside the thumbnail. */
export const PHONE_ROW_HEIGHT = 80;
/** The list header's height (px); it sits above the rows inside the scrolling area. */
export const HEADER_HEIGHT = 40;

/**
 * The fixed sizes the list's virtualizer lays rows out by, for the width the page is at. Below `md` (`phone`) the
 * column names are hidden, so the header takes no room, except while posts are ticked (`ticking`): it then holds the
 * bulk bar. These must stay in step with the classes of ListRow and ListHeader.
 */
export function listMetrics({ phone, ticking }: { phone: boolean; ticking: boolean }): { rowHeight: number; headerHeight: number } {
  return {
    rowHeight: phone ? PHONE_ROW_HEIGHT : ROW_HEIGHT,
    headerHeight: phone && !ticking ? 0 : HEADER_HEIGHT,
  };
}
