import { useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { ReactNode, Ref, RefObject } from 'react';
import { PROFILE_MIN_POSTS } from '../../../shared/types.ts';
import type { Folder, Label, PostDetail } from '../../../shared/types.ts';
import { useFolders, useLabels, useUpdatePost } from '../api/hooks.ts';
import { Caption } from './Caption.tsx';
import { DownloadButton } from './DownloadButton.tsx';
import { FolderPicker } from './FolderPicker.tsx';
import { LabelPicker } from './LabelPicker.tsx';
import { NoteField } from './NoteField.tsx';
import type { NoteFieldHandle } from './NoteField.tsx';
import { CheckIcon, FolderIcon, LockIcon } from './icons.tsx';
import { ProfileAvatar } from './ProfileAvatar.tsx';

const sectionTitle = 'text-[11px] font-semibold uppercase tracking-[0.08em] text-muted';
const statusBadge = 'inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium leading-none';
/** "Oct 21, 2026, 2:56 PM" in the viewer's own format: to the minute, as people say when something happened. */
const when = (date: Date) => date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const chip = 'inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-raised/60 py-1 ps-2.5 pe-2.5 text-xs font-medium';
/** Edit labels and Edit folders: 26 px tall, so 44 px to tap on a touch screen (M4; alone in their row, so no overlap). */
const smallButton =
  'shrink-0 rounded-lg border border-line px-2.5 py-1 text-xs font-medium text-muted hover:border-muted/40 hover:bg-raised hover:text-fg aria-expanded:border-accent/50 aria-expanded:bg-accent/8 aria-expanded:text-accent tap-target';
/**
 * A hashtag, which leaves the post for the library searched for it: taller on a touch screen, and further apart, so a
 * tap meant for the next one, or a finger scrolling the details, does not pick it.
 */
const hashtag =
  'max-w-full truncate rounded-full bg-accent/10 py-1 ps-2.5 pe-2.5 text-xs text-accent hover:bg-accent/20 pointer-coarse:py-2';

type ChipRowProps = {
  title: string;
  chips: ReactNode[];
  /** What the row says when it has no chips. */
  none: string;
  button: {
    ref: RefObject<HTMLButtonElement | null>;
    label: string;
    open: boolean;
    onToggle: () => void;
    /** The key that opens the picker too (L, F). */
    shortcut: string;
  };
};

/** A row of chips with the button that opens the picker to change them. */
function ChipRow({ title, chips, none, button }: ChipRowProps) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h3 className={sectionTitle}>{title}</h3>
        <button
          ref={button.ref}
          type="button"
          onClick={button.onToggle}
          aria-haspopup="dialog"
          aria-expanded={button.open}
          aria-keyshortcuts={button.shortcut}
          title={`${button.label} (${button.shortcut})`}
          className={smallButton}
        >
          {button.label}
        </button>
      </div>
      {chips.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">{chips}</ul>
      ) : (
        <p className="text-sm text-muted">{none}</p>
      )}
    </div>
  );
}

type Picker = 'label' | 'folder';
/** What PostDetails' commands can do with the pickers. */
type OrganizeHandle = { open(picker: Picker): void };

/** The post's labels and folders as chips, each row with its picker. */
function Organize({ post, handle }: { post: PostDetail; handle: Ref<OrganizeHandle> }) {
  const labelList = useLabels().data;
  const folderList = useFolders().data;
  const labels = useMemo(() => new Map((labelList ?? []).map((l) => [l.id, l])), [labelList]);
  const folders = useMemo(() => new Map((folderList ?? []).map((f) => [f.id, f])), [folderList]);
  const [picker, setPicker] = useState<Picker | null>(null);
  const labelButton = useRef<HTMLButtonElement>(null);
  const folderButton = useRef<HTMLButtonElement>(null);
  // A picker is placed next to its button, and closes when anything around it scrolls. So a button out of view is
  // scrolled into view first, and its picker opens on the next frame, once that scroll has happened; one in view opens
  // its picker at once.
  useImperativeHandle(
    handle,
    () => ({
      open(which) {
        const button = (which === 'label' ? labelButton : folderButton).current;
        if (!button) return;
        const before = button.getBoundingClientRect().top;
        button.scrollIntoView({ block: 'nearest' });
        if (button.getBoundingClientRect().top === before) setPicker(which);
        else requestAnimationFrame(() => setPicker(which));
      },
    }),
    [],
  );

  const toggle = (which: Picker) => () => setPicker(picker === which ? null : which);
  return (
    <>
      <ChipRow
        title="Labels"
        none="No labels"
        chips={post.labelIds
          .flatMap((id) => labels.get(id) ?? [])
          .map((l: Label) => (
            <li key={l.id} className={chip}>
              <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: l.color }} />
              <bdi dir="auto" className="min-w-0 truncate">
                {l.name}
              </bdi>
            </li>
          ))}
        button={{
          ref: labelButton,
          label: post.labelIds.length > 0 ? 'Edit labels' : 'Add labels',
          open: picker === 'label',
          onToggle: toggle('label'),
          shortcut: 'L',
        }}
      />
      <ChipRow
        title="Folders"
        none="Not in any folder"
        chips={post.folderIds
          .flatMap((id) => folders.get(id) ?? [])
          .map((f: Folder) => (
            <li key={f.id} className={chip}>
              {f.emoji ? <span aria-hidden>{f.emoji}</span> : <FolderIcon className="size-3.5 text-muted" />}
              <bdi dir="auto" className="min-w-0 truncate">
                {f.name}
              </bdi>
            </li>
          ))}
        button={{
          ref: folderButton,
          label: post.folderIds.length > 0 ? 'Edit folders' : 'Add to folders',
          open: picker === 'folder',
          onToggle: toggle('folder'),
          shortcut: 'F',
        }}
      />
      {picker === 'label' && (
        <LabelPicker anchor={labelButton} postIds={[post.id]} current={post.labelIds} onDone={() => setPicker(null)} />
      )}
      {picker === 'folder' && (
        <FolderPicker anchor={folderButton} postIds={[post.id]} current={post.folderIds} onDone={() => setPicker(null)} />
      )}
    </>
  );
}

/** What a viewer's keys can do in the details (`L`, `F` and `N`, in Triage and the popup). */
export type PostDetailsCommands = { openLabels(): void; openFolders(): void; focusNote(): void };

type PostDetailsProps = {
  post: PostDetail;
  /** A hashtag was chosen: show the library searched for it. */
  onSearchTag: (tag: string) => void;
  /** View profile was chosen: show the profile of the post's account (every saved post of it). */
  onOpenProfile: (username: string) => void;
  /** Lets the viewer's keys open the label and folder pickers and go to the note. */
  commands?: Ref<PostDetailsCommands>;
};

/** What the details area shows while the post is still being fetched. */
export function PostDetailsSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-4">
      <div className="h-3 w-2/5 rounded-md bg-raised motion-safe:animate-pulse" />
      <div className="h-8 w-3/5 rounded-lg bg-raised motion-safe:animate-pulse" />
      <div className="h-24 rounded-lg bg-raised motion-safe:animate-pulse" />
      <div className="h-3 w-4/5 rounded bg-raised motion-safe:animate-pulse" />
    </div>
  );
}

/**
 * Everything the post popup shows beside the player about one loaded post, top to bottom: who posted it (with
 * badges for a private account, a post Instagram no longer shows, and one gone from the export), when it was saved,
 * the watched toggle, the download and (for an account saved from often) View profile, the full caption and its hashtags, the labels and folders, and the note.
 * (The link to Instagram is in the popup's header and under the player.) Render it with `key={post.id}` so
 * nothing typed into the note carries over to another post. Triage shows it too; both work it by key (`commands`).
 */
export function PostDetails({ post, onSearchTag, onOpenProfile, commands }: PostDetailsProps) {
  const { mutate } = useUpdatePost();
  const organize = useRef<OrganizeHandle>(null);
  const note = useRef<NoteFieldHandle>(null);
  useImperativeHandle(
    commands,
    () => ({
      openLabels: () => organize.current?.open('label'),
      openFolders: () => organize.current?.open('folder'),
      focusNote: () => note.current?.focus(),
    }),
    [],
  );
  const saved = new Date(post.savedAt * 1000);
  const watchedAt = post.watched && post.watchedAt !== null ? new Date(post.watchedAt * 1000) : null;
  const isPrivate = post.isPrivate === true;
  const unavailable = post.igStatus === 'unavailable';
  // An account saved from often enough has a profile to go to (the same rule as the sidebar's Profiles).
  const profile = post.ownerUsername !== null && post.ownerPostCount >= PROFILE_MIN_POSTS ? post.ownerUsername : null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        {(post.ownerName || post.removedAt !== null || isPrivate || unavailable) && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {post.ownerName && (
              <bdi dir="auto" className="text-sm font-medium text-fg">
                {post.ownerName}
              </bdi>
            )}
            {isPrivate && (
              <span className={`${statusBadge} border border-line bg-raised text-fg`}>
                <LockIcon className="size-3" strokeWidth={2.25} />
                Private account
              </span>
            )}
            {unavailable && <span className={`${statusBadge} bg-danger/15 text-danger`}>Not available on Instagram</span>}
            {post.removedAt !== null && (
              <span className={`${statusBadge} bg-danger/15 text-danger`}>Removed from Instagram</span>
            )}
          </div>
        )}
        <p className="text-xs text-muted">
          Saved <time dateTime={saved.toISOString()}>{when(saved)}</time>
          {watchedAt && (
            <>
              {' · '}Watched <time dateTime={watchedAt.toISOString()}>{when(watchedAt)}</time>
            </>
          )}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => mutate({ postId: post.id, watched: !post.watched })}
          aria-pressed={post.watched}
          aria-keyshortcuts="W"
          title={post.watched ? 'Mark as not watched (W)' : 'Mark as watched (W)'}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-muted hover:border-success/60 hover:bg-success/8 hover:text-success aria-pressed:border-success aria-pressed:bg-success aria-pressed:text-canvas aria-pressed:hover:text-canvas"
        >
          <CheckIcon className="size-4" strokeWidth={2.5} />
          Watched
          {/* A touch screen has no keys to hint at. */}
          <kbd aria-hidden className="rounded border border-current/40 px-1 font-sans text-[10px] leading-4 opacity-70 pointer-coarse:hidden">
            W
          </kbd>
        </button>
        <DownloadButton post={post} />
        {profile !== null && (
          <button
            type="button"
            onClick={() => onOpenProfile(profile)}
            aria-label={`View profile of @${profile}, ${post.ownerPostCount.toLocaleString()} saved posts`}
            title={`See all ${post.ownerPostCount.toLocaleString()} saved posts of @${profile}`}
            className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-muted hover:border-accent/50 hover:bg-accent/8 hover:text-accent"
          >
            <ProfileAvatar username={profile} className="size-4 text-[9px]" />
            View profile
            <span className="rounded-full bg-raised px-1.5 text-[11px] leading-4 tabular-nums">
              {post.ownerPostCount.toLocaleString()}
            </span>
          </button>
        )}
      </div>

      <section className="flex flex-col gap-3">
        {post.caption !== '' ? (
          <Caption text={post.caption} className="text-sm leading-relaxed" />
        ) : (
          <p className="text-sm italic text-muted">No caption</p>
        )}
        {post.hashtags.length > 0 && (
          <ul aria-label="Hashtags" className="flex flex-wrap gap-1.5 pointer-coarse:gap-2">
            {post.hashtags.map((tag) => (
              <li key={tag} className="max-w-full">
                <button
                  type="button"
                  onClick={() => onSearchTag(tag)}
                  title={`Search for #${tag}`}
                  className={hashtag}
                >
                  <bdi dir="auto">#{tag}</bdi>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Organize post={post} handle={organize} />

      <NoteField postId={post.id} initial={post.note} handle={note} />
    </div>
  );
}
