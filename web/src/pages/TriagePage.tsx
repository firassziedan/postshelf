import { useEffect, useMemo, useRef } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { normalizedQueryKey } from '../../../shared/query.ts';
import type { LibraryQuery, PostDetail } from '../../../shared/types.ts';
import { ApiError } from '../api/client.ts';
import { useDownloadPost } from '../api/downloads.ts';
import { useFolders, useLabels, usePost, useUpdatePost } from '../api/hooks.ts';
import { useEnrichPost } from '../api/instagram.ts';
import { useStrayDropGuard } from '../components/AppShell.tsx';
import { outlineButton } from '../components/importUi.tsx';
import { InstagramBanner } from '../components/InstagramBanner.tsx';
import { ArrowLeftIcon, ExternalIcon, KindIcon } from '../components/icons.tsx';
import { LoadFailed } from '../components/LibraryMessage.tsx';
import { PostDetails, PostDetailsSkeleton } from '../components/PostDetails.tsx';
import type { PostDetailsCommands } from '../components/PostDetails.tsx';
import { PostNav } from '../components/PostNav.tsx';
import { TRIAGE_HEADER, TRIAGE_HEADER_LINK, TRIAGE_ROOT } from '../components/postViewerClasses.ts';
import { PostViewerBody } from '../components/PostViewerBody.tsx';
import { PlayerPlaceholder, PostPlayer } from '../components/PostPlayer.tsx';
import type { PlayerHandle } from '../components/player/NativePlayer.tsx';
import { ToastViewport, useToast } from '../components/Toast.tsx';
import { KeyHelp } from '../components/triage/KeyHelp.tsx';
import { ResumePrompt } from '../components/triage/ResumePrompt.tsx';
import { UpcomingStrip } from '../components/triage/UpcomingStrip.tsx';
import { ViewerActionBar } from '../components/ViewerActionBar.tsx';
import { libraryLink, profileLink } from '../lib/libraryLink.ts';
import type { TriageEntry } from '../lib/libraryLink.ts';
import { POST_KIND } from '../lib/postKind.ts';
import { querySummary } from '../lib/querySummary.ts';
import { triageKeyAction, triageKeyPhase } from '../lib/triageKeys.ts';
import type { TriageAction } from '../lib/triageKeys.ts';
import { errorMessage } from '../queryClient.ts';
import { createEnrichRunner, needsEnrichment } from '../state/popupEnrichment.ts';
import { useInstagramActivity } from '../state/useInstagramActivity.ts';
import { useLibraryQuery } from '../state/useLibraryQuery.ts';
import { useShortcutKeys } from '../state/useShortcutKeys.ts';
import { useTriageLookAhead, useTriageWalk } from '../state/useTriage.ts';

const message = 'flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm';

/** The list's name in the header: each part on its own (see querySummary), so names in Arabic keep their places. */
function Summary({ query }: { query: LibraryQuery }) {
  const folders = useFolders().data;
  const labels = useLabels().data;
  const parts = querySummary(query, { folders, labels });
  return (
    <span className="text-muted">
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && ' · '}
          <bdi>{part}</bdi>
        </span>
      ))}
    </span>
  );
}

/** Who posted the post shown, with its kind: the details' own title (the popup has it in its header). */
function PostTitle({ post }: { post: PostDetail }) {
  return (
    <div className="mb-4 flex items-center gap-2">
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-raised px-2 py-1 text-[11px] font-semibold leading-none text-muted">
        <KindIcon kind={post.kind} className="size-3" />
        {POST_KIND[post.kind].name}
      </span>
      <h2 className="min-w-0 flex-1 truncate text-base font-semibold">
        {post.ownerUsername ? <bdi>@{post.ownerUsername}</bdi> : <span className="font-normal italic text-muted">unknown account</span>}
      </h2>
    </div>
  );
}

/**
 * Triage (`/triage?<library query>`): one post at a time from the list the library query describes, in its order (a
 * folder or a label plays as a list), to work through the backlog by key. The post plays on the left, its details,
 * labels, folders and note are on the right, and the posts up next are in a strip below; on a phone they are one page
 * that scrolls, Up next last (see PostViewerBody). See TriagePage for the keys.
 */
function Triage({ query }: { query: LibraryQuery }) {
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const walk = useTriageWalk(query);
  const { shown, ids } = walk;
  const post = usePost(shown?.id);
  const loaded = shown !== null && post.data?.id === shown.id ? post.data : undefined;
  const { mutate: updatePost } = useUpdatePost();
  const download = useDownloadPost();
  const { notePlaying } = useInstagramActivity(true);
  const feed = query.sort === 'saved_desc';
  useTriageLookAhead(ids, shown, feed);
  useStrayDropGuard();
  const root = useRef<HTMLDivElement>(null);
  const player = useRef<PlayerHandle>(null);
  const details = useRef<PostDetailsCommands>(null);

  // Instagram is asked about the post shown when it has not been yet, as the popup does: one post at a time.
  const enrich = useEnrichPost();
  const runner = useMemo(() => createEnrichRunner(enrich), [enrich]);
  const loadedId = loaded?.id ?? null;
  const needed = loaded !== undefined && needsEnrichment(loaded);
  useEffect(() => {
    runner.show(loadedId, needed);
  }, [runner, loadedId, needed]);
  useEffect(() => () => runner.close(), [runner]);

  const { resumeFailed } = walk;
  useEffect(() => {
    if (resumeFailed)
      toast.error("Couldn't read where you stopped in this list, so triage starts from the top. Your place is kept until you move on.");
  }, [resumeFailed, toast]);

  // Leaving goes back to the library: one step back when the ▶ Triage button opened triage, so the history holds no
  // extra entry; otherwise (a link, a bookmark) the library replaces triage. Once is enough (history moves later).
  const leaving = useRef(false);
  const fromLibrary = (location.state as Partial<TriageEntry> | null)?.fromLibrary === true;
  const exit = () => {
    if (leaving.current) return;
    leaving.current = true;
    if (fromLibrary && (window.history.state?.idx ?? 0) > 0) navigate(-1);
    else navigate(libraryLink(query), { replace: true });
  };
  const exitLink = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    exit();
  };

  const step = (which: 'prev' | 'next') => {
    if (!walk.step(which) && which === 'next' && shown !== null) toast.info("That's the last post in this view.");
  };
  const toggleWatched = () => {
    if (loaded) updatePost({ postId: loaded.id, watched: !loaded.watched });
  };
  const act = (action: TriageAction) => {
    if (action === 'exit') return exit();
    if (action === 'prev' || action === 'next') return step(action);
    if (!loaded) return;
    if (action === 'prevItem' || action === 'nextItem') player.current?.stepItem(action === 'nextItem' ? 1 : -1);
    else if (action === 'toggleWatched') toggleWatched();
    else if (action === 'download') download.mutate(loaded.id);
    else if (action === 'labels') details.current?.openLabels();
    else if (action === 'folders') details.current?.openFolders();
    else if (action === 'note') details.current?.focusNote();
    else if (loaded.url !== '') window.open(loaded.url, '_blank', 'noopener,noreferrer');
  };
  useShortcutKeys({ root, decide: triageKeyAction, phaseOf: triageKeyPhase, act });

  // The app's own player says when the post's last video ended: that marks it watched, unless it already is (P15).
  const markWatchedAtEnd = () => {
    if (loaded && !loaded.watched) updatePost({ postId: loaded.id, watched: true });
  };

  // The keyboard is not left on the page top when what had it went away with the post before (its Watched button).
  const shownId = shown?.id ?? null;
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body) root.current?.focus({ preventScroll: true });
  }, [shownId]);

  let content: ReactNode;
  if (walk.list.status === 'failed')
    content = (
      <div className="relative h-full">
        <LoadFailed message={errorMessage(walk.list.error)} onRetry={walk.retry} />
      </div>
    );
  else if (walk.list.status === 'loading') content = <p className={`${message} text-muted`}>Loading the list…</p>;
  else if (ids.length === 0)
    content = (
      <div className={message}>
        <p className="text-base font-medium">Nothing to triage in this view.</p>
        <Link to={libraryLink(query)} onClick={exitLink} className={outlineButton}>
          Back to the library
        </Link>
      </div>
    );
  else if (walk.offer !== null)
    content = (
      <ResumePrompt
        index={walk.offer.index}
        total={ids.length}
        updatedAt={walk.offer.updatedAt}
        onResume={walk.resume}
        onStartOver={walk.startFromTop}
      />
    );
  else if (shown === null) content = <p className={`${message} text-muted`}>Loading the list…</p>;
  else {
    let body: ReactNode = <PostDetailsSkeleton />;
    if (loaded)
      body = (
        <>
          <PostTitle post={loaded} />
          <PostDetails
            key={loaded.id}
            post={loaded}
            commands={details}
            onSearchTag={(tag) => navigate(libraryLink({ ...query, q: `#${tag}` }))}
            onOpenProfile={(username) => navigate(profileLink(username))}
          />
        </>
      );
    else if (post.isError)
      body = (
        <div className="flex flex-col items-start gap-3 text-sm">
          <p role="alert">
            {post.error instanceof ApiError && post.error.status === 404
              ? 'This post is no longer in the library.'
              : `Could not load the post: ${errorMessage(post.error)}`}
          </p>
          <button type="button" onClick={() => void post.refetch()} className={outlineButton}>
            Try again
          </button>
        </div>
      );
    content = (
      <PostViewerBody
        kind="triage"
        media={
          loaded ? (
            <PostPlayer post={loaded} onEnded={markWatchedAtEnd} onPlaying={notePlaying} handle={player} feed={feed} />
          ) : (
            <PlayerPlaceholder busy={post.isPending} />
          )
        }
        details={body}
        detailsKey={shown.id}
        detailsBusy={!loaded && post.isPending}
        upNext={<UpcomingStrip query={query} ids={ids} from={shown.index + 1} onJump={walk.jump} />}
      />
    );
  }

  return (
    <div ref={root} data-keys-home tabIndex={-1} className={TRIAGE_ROOT}>
      <InstagramBanner />
      <header className={TRIAGE_HEADER}>
        <Link to={libraryLink(query)} onClick={exitLink} title="Back to the library (Esc)" className={TRIAGE_HEADER_LINK}>
          <ArrowLeftIcon className="size-4 rtl:-scale-x-100" />
          Library
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-sm">
          <span className="font-semibold">Triage</span> <Summary query={query} />
        </h1>
        {shown !== null && (
          <PostNav
            position={{ number: shown.index + 1, total: ids.length }}
            loading={false}
            hasPrev={shown.index > 0}
            hasNext={shown.index < ids.length - 1}
            busy={false}
            onStep={step}
          />
        )}
        {loaded && loaded.url !== '' && (
          <a
            href={loaded.url}
            target="_blank"
            rel="noopener noreferrer"
            title="Open on Instagram (O)"
            aria-keyshortcuts="O"
            className={TRIAGE_HEADER_LINK}
          >
            <ExternalIcon className="size-3.5" />
            <span className="max-lg:sr-only">Open on Instagram</span>
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
        <KeyHelp />
      </header>
      <main className="min-h-0 flex-1">{content}</main>
      {/* On a phone, Prev, Watched and Next where a thumb reaches (M5): one Watched and one Next per post. */}
      {shown !== null && (
        <ViewerActionBar
          nav={{ hasPrev: shown.index > 0, hasNext: shown.index < ids.length - 1, busy: false, onStep: step }}
          watched={loaded ? loaded.watched : null}
          onToggleWatched={toggleWatched}
        />
      )}
      <ToastViewport />
    </div>
  );
}

/**
 * Triage mode, for working through a list: the library's current filters and sort, one post at a time (see Triage).
 *
 * | Key | Does |
 * | --- | --- |
 * | ← → | Previous / next post (the post left stays as it is: skipping is not a state) |
 * | Shift+← → | Previous / next item of a carousel |
 * | W | Mark watched, or not watched (a video played to its end marks it watched too) |
 * | D | Download (the single download, through the "while you watch" lane) |
 * | L, F | Open the label or folder picker |
 * | N | Go to the note |
 * | O | Open the post on Instagram in a new tab |
 * | Esc | Back to the library (a note being typed is saved first) |
 *
 * None of them fires while the user types (the note, a new label's name) or a picker or the key help is open, except
 * Escape, which a picker or a name form takes for itself first (see useShortcutKeys). The arrows step posts even while
 * the video has the keyboard, and it does not seek then.
 *
 * It remembers where it stopped, per filter, and offers to go on from there the next time (see useTriageWalk). While it
 * is open the user counts as active (Instagram's interactive lane stays open), and the next 3 posts are made ready to
 * play one at a time (see useTriageLookAhead).
 */
export function TriagePage() {
  const [query] = useLibraryQuery();
  // A new filter (Back to another triage) starts afresh: its own position, its own walk.
  return <Triage key={normalizedQueryKey(query)} query={query} />;
}
