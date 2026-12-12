/** The bulk actions that run on one click, and so ask first over a large selection (see needsConfirm). */
export type ConfirmedAction = 'watched' | 'unwatched' | 'download' | 'trash' | 'restore';

/** What the question and its confirm button say. `detail` is what cannot be taken back, when there is something. */
export type ConfirmCopy = { question: string; detail: string | null; confirm: string };

/**
 * The question a one-click bulk action asks before it runs over `count` posts; `all` when they were ticked by "select
 * all", which the question then says ("Mark all 41,203 posts…"), so a slip after ticking the header box is plain.
 */
export function confirmCopy(action: ConfirmedAction, count: number, all: boolean): ConfirmCopy {
  const posts = `${all ? 'all ' : ''}${count.toLocaleString()} ${count === 1 ? 'post' : 'posts'}`;
  switch (action) {
    case 'watched':
      return { question: `Mark ${posts} as watched?`, detail: null, confirm: 'Mark watched' };
    case 'unwatched':
      // The server clears watched_at: the dates the post details show are gone for good.
      return { question: `Mark ${posts} as not watched?`, detail: 'Their watched dates are cleared.', confirm: 'Mark unwatched' };
    case 'download':
      return { question: `Queue ${posts} for download?`, detail: 'Posts downloaded or queued already are skipped.', confirm: 'Download' };
    case 'trash':
      return { question: `Move ${posts} to the Trash?`, detail: 'You can restore them from the Trash.', confirm: 'Move to Trash' };
    case 'restore':
      return { question: `Restore ${posts} from the Trash?`, detail: null, confirm: 'Restore' };
  }
}
