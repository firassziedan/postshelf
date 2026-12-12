import { isCancelledError } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import type { PostCard } from '../../../shared/types.ts';
import { ApiError, isLockedError } from '../api/client.ts';
import { useDownloadPost } from '../api/downloads.ts';
import { useUpdatePost } from '../api/hooks.ts';
import { useEnrichPost } from '../api/instagram.ts';
import { tabbable } from '../lib/focusable.ts';
import { libraryLink, postIdOf, postLink, profileLink } from '../lib/libraryLink.ts';
import { POST_KIND } from '../lib/postKind.ts';
import { restoreFocus } from '../lib/restoreFocus.ts';
import { triageKeyAction, triageKeyPhase } from '../lib/triageKeys.ts';
import type { TriageAction } from '../lib/triageKeys.ts';
import { errorMessage } from '../queryClient.ts';
import { createEnrichRunner, needsEnrichment } from '../state/popupEnrichment.ts';
import { usePopupPost } from '../state/postAddress.ts';
import { useInstagramActivity } from '../state/useInstagramActivity.ts';
import { useLibraryQuery } from '../state/useLibraryQuery.ts';
import type { RevealRef } from '../state/useRevealPost.ts';
import { usePostNeighbors } from '../state/usePostNeighbors.ts';
import type { Step } from '../state/usePostNeighbors.ts';
import { useShortcutKeys } from '../state/useShortcutKeys.ts';
import { PostDetails, PostDetailsSkeleton } from './PostDetails.tsx';
import type { PostDetailsCommands } from './PostDetails.tsx';
import { PostNav } from './PostNav.tsx';
import { PostNotFoundText } from './PostNotFound.tsx';
import { HEADER_ACTION, POPUP_FRAME, POPUP_HEADER } from './postViewerClasses.ts';
import { PostViewerBody } from './PostViewerBody.tsx';
import { PlayerPlaceholder, PostPlayer } from './PostPlayer.tsx';
import type { PlayerHandle } from './player/NativePlayer.tsx';
import { useToast } from './Toast.tsx';
import { KeyHelp } from './triage/KeyHelp.tsx';
import { ViewerActionBar } from './ViewerActionBar.tsx';
import { ExternalIcon, KindIcon, XIcon } from './icons.tsx';

/** Whether Back would stay in this app (it leads to the library the post was opened from) rather than leave it. */
const canGoBackInApp = (): boolean => (window.history.state?.idx ?? 0) > 0;

const message = 'flex flex-col items-start gap-3 text-sm';
const textButton = 'rounded-md border border-line px-3 py-1.5 text-sm hover:bg-raised';

type PostPopupProps = {
  /** The route's key: the post's library id, or a shortcode from a link made before A19. */
  postKey: string;
  /** How to scroll the library behind the popup to a post, when the list or grid that is shown has said how. */
  revealRef: RevealRef;
};

/**
 * The post popup, shown over the library while the route is `/p/:postKey`: the post plays on the left (see
 * {@link PostPlayer}) and its details, note, labels and folders are on the right. The grid or list underneath
 * stays mounted, so closing the popup leaves it exactly as it was, scroll position included.
 *
 * Prev and Next (← and →) walk the list the post was opened from, in the order it shows, without closing
 * the popup; Shift+← and Shift+→ walk a carousel's slides; `w` toggles watched. The rest of Triage's keys work here too
 * (D downloads, L and F open the label and folder pickers, N goes to the note, O opens the post on Instagram), and the
 * `?` in the header lists them all (see triageKeyAction). Stepping replaces the history entry, so Escape, the ✕ and the
 * backdrop still return to the library in one step. A post whose last video plays to its end is marked watched (never
 * unmarked, and the popup stays on it: P15). On a phone, Prev, Watched and Next are in a bar at the bottom too (M5).
 *
 * A post opens at its library id. One opened at its shortcode (an old link or bookmark, a pasted Instagram path) moves
 * to its id once it has loaded, in place, so Back and Forward never return to the code (A19; the browser's history has
 * already recorded that one visit by then).
 *
 * It is modal: a dimmed backdrop (clicking it closes the popup), Tab stays inside. Closing goes back to the
 * library with the same search parameters, and keyboard focus returns to the tile or row of the post last
 * shown (the library scrolls to it first when it is out of view), or to the page's main area when that is no
 * longer on screen.
 *
 * While it is open the user counts as active, which keeps Instagram's interactive lane open. A post Instagram has not
 * been asked about yet, or that came back without a thumbnail, is asked about once while the popup stays open (each
 * post it steps to included, one at a time); its thumbnail and badges then appear here and on its tile.
 */
export function PostPopup({ postKey, revealRef }: PostPopupProps) {
  const navigate = useNavigate();
  const { search, key: locationKey } = useLocation();

  // Leaving once is enough. Stepping back takes a moment (history moves asynchronously), and a second
  // Escape, or the ✕ after Escape, in that moment would step back again, out of the library and maybe out
  // of the app. A new location (another post replacing this one, say) makes the popup closable again.
  const closing = useRef(false);
  useEffect(() => {
    closing.current = false;
  }, [locationKey]);
  const close = () => {
    if (closing.current) return;
    closing.current = true;
    // Opened from the library (the usual way): step back, so the history holds no extra entry. Opened by
    // a link, a bookmark or a reload: there is nothing to step back to, so replace it with the library.
    if (canGoBackInApp()) navigate(-1);
    else navigate({ pathname: '/', search }, { replace: true });
  };

  // The post the address names. One opened at its shortcode moves to its id once it has loaded, in place (A19; see
  // usePopupPost). After the reset above, so that a new location has made the popup closable again when the move reads
  // `closing`.
  const post = usePopupPost(postKey, closing);
  const loaded = post.data;
  const [query] = useLibraryQuery();
  const neighbors = usePostNeighbors(query, loaded?.id);
  const { mutate: updatePost } = useUpdatePost();
  const download = useDownloadPost();
  const enrich = useEnrichPost();
  const { notePlaying } = useInstagramActivity(true);
  const player = useRef<PlayerHandle>(null);
  const details = useRef<PostDetailsCommands>(null);
  const toast = useToast();
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  // Where focus goes once the popup is gone; a hashtag search has no tile to go back to.
  const focusAfter = useRef<'opener' | 'main'>('opener');
  // The id of the post the popup was opened with, and the last post it showed (with its place in the list). Until one
  // has loaded, that is the post the address names by id, if it does: the tile it was opened from links there.
  const openedWith = useRef<number | null>(null);
  const addressedId = postIdOf(postKey);
  const lastShown = useRef<{ post: Pick<PostCard, 'id'> | null; index: number | null }>({
    post: addressedId === null ? null : { id: addressedId },
    index: null,
  });
  const index = neighbors.position ? neighbors.position.number - 1 : null;
  useEffect(() => {
    if (!loaded) return;
    openedWith.current ??= loaded.id;
    lastShown.current = { post: loaded, index };
  });

  // Instagram is asked about the post shown, once per popup, one post at a time: stepping on, or closing, gives up
  // the ask still waiting (see createEnrichRunner).
  const runner = useMemo(() => createEnrichRunner(enrich), [enrich]);
  const loadedId = loaded?.id ?? null;
  const needed = loaded !== undefined && needsEnrichment(loaded);
  useEffect(() => {
    runner.show(loadedId, needed);
  }, [runner, loadedId, needed]);
  useEffect(() => () => runner.close(), [runner]);

  const searchTag = (tag: string) => {
    if (closing.current) return;
    closing.current = true;
    focusAfter.current = 'main';
    navigate(libraryLink({ ...query, q: `#${tag}` }));
  };
  const openProfile = (username: string) => {
    // Opened from this profile: the profile is right behind the popup, filters and all.
    if (query.owner === username) return close();
    if (closing.current) return;
    closing.current = true;
    focusAfter.current = 'main';
    navigate(profileLink(username));
  };

  // Prev and Next. Until the other post shows (or has failed to load), the buttons and keys do nothing, so a
  // second press cannot start another step. The note of the post being left is saved as its field goes away
  // (see NoteField). A step is over when the location changes, so it is remembered by the location it began at.
  const [leavingFrom, setLeavingFrom] = useState<string | null>(null);
  const stepping = leavingFrom === locationKey || post.isPending;
  const step = async (which: Step) => {
    if (closing.current || stepping || (which === 'prev' ? !neighbors.hasPrev : !neighbors.hasNext)) return;
    setLeavingFrom(locationKey);
    try {
      const next = await neighbors.idOf(which);
      if (!closing.current) navigate(postLink({ id: next }, search), { replace: true });
    } catch (error) {
      setLeavingFrom(null);
      // Once the popup is closing (Escape pressed during the step), an error would only appear over the library. A
      // step the dashboard's lock ended (LOCKED, or the read the purge gave up) says nothing: the lock screen does (A14).
      if (!closing.current && !isLockedError(error) && !isCancelledError(error)) toast.error(errorMessage(error));
    }
  };

  const toggleWatched = () => {
    if (loaded) updatePost({ postId: loaded.id, watched: !loaded.watched });
  };

  // The same keys as Triage's, for the same details (UX-8): leaving is closing here.
  const act = (action: TriageAction) => {
    if (action === 'exit') return close();
    if (action === 'prev' || action === 'next') return void step(action);
    if (action === 'prevItem' || action === 'nextItem') return player.current?.stepItem(action === 'nextItem' ? 1 : -1);
    if (!loaded) return;
    if (action === 'toggleWatched') toggleWatched();
    else if (action === 'download') {
      // As the Download (or Retry) button: nothing while the post is queued, downloading or already downloaded.
      const state = loaded.downloadState;
      if ((state === 'none' || state === 'failed') && !download.isPending) download.mutate(loaded.id);
    }
    else if (action === 'labels') details.current?.openLabels();
    else if (action === 'folders') details.current?.openFolders();
    else if (action === 'note') details.current?.focusNote();
    else if (loaded.url !== '') window.open(loaded.url, '_blank', 'noopener,noreferrer');
  };

  // The app's own player says when the post's last video ended: that marks it watched, unless it already is (P15).
  const markWatchedAtEnd = () => {
    if (loaded && !loaded.watched) updatePost({ postId: loaded.id, watched: true });
  };

  // The keys (see useShortcutKeys). Escape closes the popup unless something inside it used the key first (an open
  // picker, the key help, a new label or folder name form). The note field needs no special case: closing unmounts it,
  // which saves it. The other keys are shortcuts, so they stay out of the way of typing and of a picker.
  useShortcutKeys({ root: dialog, decide: triageKeyAction, phaseOf: triageKeyPhase, act });

  // Focus moves in when the popup opens and again when another post replaces this one (Back, Forward), unless
  // it is already inside: stepping with the buttons leaves it on the button that was pressed.
  useEffect(() => {
    const box = dialog.current;
    const active = document.activeElement;
    if (!box || !active || active === box || !box.contains(active)) closeButton.current?.focus({ preventScroll: true });
  }, [postKey]);
  // And it is not left on the page top when the thing that had it (the Retry button, a skeleton) is replaced.
  const state = loaded ? 'loaded' : post.isError ? 'failed' : 'loading';
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body) closeButton.current?.focus({ preventScroll: true });
  }, [state]);

  // When the popup goes away, focus returns to the library: the post last shown, scrolled to if the popup
  // moved on from the one it was opened with.
  useEffect(
    () => () => {
      const { post: last, index: lastIndex } = lastShown.current;
      if (focusAfter.current === 'main') return restoreFocus(null);
      const moved = last?.id !== openedWith.current && lastIndex !== null && revealRef.current !== null;
      restoreFocus(last, moved ? () => revealRef.current?.(lastIndex) : undefined);
    },
    [revealRef],
  );

  // Tab goes round inside the popup. (A picker is a separate popover that traps Tab itself; its keys reach
  // here too, through the React tree, and are not ours to handle.)
  const trapTab = (e: ReactKeyboardEvent) => {
    const box = dialog.current;
    if (e.key !== 'Tab' || !box || !(e.target instanceof Node) || !box.contains(e.target)) return;
    // What is not drawn at this width (the phone's thumb bar on a Mac, the key help on a phone) is not a tab stop.
    const items = tabbable(box);
    const active = document.activeElement;
    const edge = e.shiftKey ? items[0] : items[items.length - 1];
    if (items.length === 0 || active === edge || (e.shiftKey && active === box)) {
      e.preventDefault();
      (e.shiftKey ? items[items.length - 1] : items[0])?.focus();
    }
  };

  const notFound = post.error instanceof ApiError && post.error.status === 404;
  const owner = loaded?.ownerUsername;

  let title: ReactNode = 'Loading post…';
  let body: ReactNode = <PostDetailsSkeleton />;
  if (loaded) {
    title = owner ? <bdi>@{owner}</bdi> : <span className="font-normal italic text-muted">unknown account</span>;
    body = <PostDetails key={loaded.id} post={loaded} commands={details} onSearchTag={searchTag} onOpenProfile={openProfile} />;
  } else if (post.isError && notFound) {
    title = 'Post not found';
    body = (
      <div className={message}>
        <PostNotFoundText postKey={postKey} />
        <button type="button" onClick={close} className={textButton}>
          Back to the library
        </button>
      </div>
    );
  } else if (post.isError) {
    title = 'Could not load the post';
    body = (
      <div className={message}>
        <p role="alert">{errorMessage(post.error)}</p>
        <button type="button" onClick={() => void post.refetch()} className={textButton}>
          Try again
        </button>
      </div>
    );
  }

  return createPortal(
    <div className="fixed inset-0 z-40 flex items-center justify-center">
      <div aria-hidden className="absolute inset-0 bg-black/60 motion-safe:animate-scrim-in" onClick={close} />
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={state === 'loading'}
        tabIndex={-1}
        onKeyDown={trapTab}
        // Full screen below 900 px (the player above the details; on a phone one page that scrolls); a centered window
        // from there up.
        className={POPUP_FRAME}
      >
        <header className={POPUP_HEADER}>
          {loaded && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-raised px-2 py-1 text-[11px] font-semibold leading-none text-muted">
              <KindIcon kind={loaded.kind} className="size-3" />
              {/* The word only from `sm`: on a phone the @owner needs the room, and the icon still says the kind (M2). */}
              <span className="max-sm:sr-only">{POST_KIND[loaded.kind].name}</span>
            </span>
          )}
          <h2 id={titleId} className="min-w-0 flex-1 truncate text-base font-semibold">
            {title}
          </h2>
          {/* Not for a post that failed to load: the position it would show is that of the post before. */}
          {state !== 'failed' && (
            <PostNav
              position={neighbors.position}
              loading={neighbors.loading}
              hasPrev={neighbors.hasPrev}
              hasNext={neighbors.hasNext}
              busy={stepping}
              onStep={(which) => void step(which)}
            />
          )}
          {loaded && loaded.url !== '' && (
            <a
              href={loaded.url}
              target="_blank"
              rel="noopener noreferrer"
              title="Open on Instagram (O)"
              aria-keyshortcuts="O"
              className={`${HEADER_ACTION} lg:px-2.5 lg:text-xs lg:font-medium`}
            >
              <ExternalIcon className="size-4 lg:size-3.5" />
              <span className="max-lg:sr-only">Open on Instagram</span>
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
          {/* Not on a touch screen, which has none of the keys, and where the header has no room to spare. */}
          <KeyHelp escapeText="Close" className="pointer-coarse:hidden" />
          <button
            ref={closeButton}
            type="button"
            onClick={close}
            aria-label="Close"
            title="Close (Esc)"
            className={HEADER_ACTION}
          >
            <XIcon className="size-5" />
          </button>
        </header>
        {/* A new post starts at the top. Keyed by the post, not the address, which moves to the id once it loads. */}
        <PostViewerBody
          kind="popup"
          media={
            loaded ? (
              <PostPlayer post={loaded} onEnded={markWatchedAtEnd} onPlaying={notePlaying} handle={player} />
            ) : (
              <PlayerPlaceholder busy={state === 'loading'} />
            )
          }
          details={body}
          detailsKey={loaded?.id ?? postKey}
        />
        {/* Inside the dialog, so Tab reaches it. Like the header's Prev/Next, not for a post that failed to load. */}
        {state !== 'failed' && (
          <ViewerActionBar
            nav={
              neighbors.loading || neighbors.position !== null
                ? {
                    hasPrev: neighbors.hasPrev,
                    hasNext: neighbors.hasNext,
                    busy: stepping || neighbors.loading,
                    onStep: (which) => void step(which),
                  }
                : null
            }
            watched={loaded ? loaded.watched : null}
            onToggleWatched={toggleWatched}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}
