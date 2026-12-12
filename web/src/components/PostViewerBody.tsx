import { useEffect, useRef } from 'react';
import type { Key, ReactNode } from 'react';
import { DETAILS, POPUP_BODY, POPUP_MEDIA, TRIAGE_BODY, TRIAGE_MEDIA, TRIAGE_ROW } from './postViewerClasses.ts';

type PostViewerBodyProps = {
  /** The post popup, or Triage (which has Up next under the post). */
  kind: 'popup' | 'triage';
  /** The player, or its placeholder. */
  media: ReactNode;
  details: ReactNode;
  /** The post the details are of: a new one starts at the top. */
  detailsKey: Key;
  /** The details are still loading. */
  detailsBusy?: boolean;
  /** Triage's Up next strip. */
  upNext?: ReactNode;
};

/**
 * What the popup and Triage show under their header: the post's media and its details (see postViewerClasses). On a
 * phone this is one page that scrolls, so a new post scrolls it back to the top too, as its details column does from
 * `md` up (which is keyed by the post). From `md` up the page does not scroll, and the reset does nothing.
 */
export function PostViewerBody({ kind, media, details, detailsKey, detailsBusy, upNext }: PostViewerBodyProps) {
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (page.current) page.current.scrollTop = 0;
  }, [detailsKey]);

  const popup = kind === 'popup';
  const row = (
    <div ref={popup ? page : undefined} className={popup ? POPUP_BODY : TRIAGE_ROW}>
      <div className={popup ? POPUP_MEDIA : TRIAGE_MEDIA}>{media}</div>
      <div key={detailsKey} aria-busy={detailsBusy} className={DETAILS}>
        {details}
      </div>
    </div>
  );
  if (popup) return row;
  return (
    <div ref={page} className={TRIAGE_BODY}>
      {row}
      {upNext}
    </div>
  );
}
