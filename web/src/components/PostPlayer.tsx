import { useEffect, useRef, useState } from 'react';
import type { ReactNode, Ref, RefObject } from 'react';
import type { Playback } from '../../../shared/instagram.ts';
import type { PostDetail } from '../../../shared/types.ts';
import { usePlayback } from '../api/playback.ts';
import { embedUrl } from '../lib/embed.ts';
import { openPickerButton } from '../lib/focusable.ts';
import { pointerWentIntoFrame, shouldTakeKeyboardBack } from '../lib/frameFocus.ts';
import { playbackLine } from '../lib/instagramCopy.ts';
import { errorMessage } from '../queryClient.ts';
import { useNow } from '../state/useNow.ts';
import { InstagramLink, NativePlayer } from './player/NativePlayer.tsx';
import type { PlayerHandle } from './player/NativePlayer.tsx';

/**
 * What the embedded page may do. No `allow-top-navigation`: nothing in the frame can take the app's tab over;
 * its links open new tabs (`allow-popups`), and those are not bound by this sandbox
 * (`allow-popups-to-escape-sandbox`), or Instagram would open sandboxed too.
 */
const SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation';
/** Full screen is allowed here too: the `allowfullscreen` attribute is ignored (with a console warning) next to `allow`. */
const ALLOW = 'autoplay; encrypted-media; picture-in-picture; fullscreen';

const frameLook = 'rounded-lg';

/** Narrower than this, Instagram's embedded page scrolls sideways and cuts the account name short. */
const MIN_FRAME_WIDTH = 326;
/** How often a countdown under the embed is worked out again (it shows minutes). */
const CLOCK_TICK_MS = 15_000;

/** The area a player fills: a size container, so what plays in it can be sized to fit (in `cq` units). */
const playerArea = 'flex min-h-0 flex-1 items-center justify-center p-3 [container-type:size]';
const lineUnder = 'shrink-0 px-3 pb-2.5 text-center text-xs text-white/60 text-balance';

/**
 * Where the keyboard goes back to from the embed: the viewer the player is in, the post popup (a dialog) or the triage
 * page, which marks itself with `data-keys-home` (and can take focus, `tabIndex={-1}`).
 */
const KEYS_HOME = '[role="dialog"], [data-keys-home]';

/**
 * Clicking in the frame (on Play, say) gives it the keyboard, and keys pressed there never reach this page, so
 * ← → and W would stop working after the first click. The keyboard is handed straight back to the viewer the
 * frame is in (KEYS_HOME): the video plays on, and the mouse works in it as before. A label or folder picker that was
 * open over the viewer is closed then (the click went past it, and the keys are not its any more). Only a click
 * counts: the pointer is over the frame when it lands, while focus that came in some other way (VoiceOver
 * moving into the frame, a Tab for anyone who works the player by keyboard) is left alone, and so is the
 * whole window losing focus (Alt-Tab), which is not the frame being clicked.
 *
 * Whether the pointer is over the frame is `:hover` where the browser reports it, and otherwise where the
 * page last saw the pointer (see pointerWentIntoFrame): Chrome reports no `:hover` for Instagram's frame.
 */
function useKeyboardBackFromFrame(frame: RefObject<HTMLIFrameElement | null>): void {
  useEffect(() => {
    let lastTab = -Infinity;
    let pointer: { x: number; y: number } | null = null;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') lastTab = e.timeStamp;
    };
    const onPointer = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
    };
    const onBlur = () => {
      // The window loses focus to the frame (or to another window or tab: then the frame is not the active element).
      setTimeout(() => {
        const el = frame.current;
        if (
          !el ||
          !shouldTakeKeyboardBack({
            frameHasFocus: document.activeElement === el,
            msSinceTab: performance.now() - lastTab,
            documentHasFocus: document.hasFocus(),
            frameHovered: el.matches(':hover') || pointerWentIntoFrame(el.getBoundingClientRect(), pointer),
          })
        )
          return;
        const dialog = el.closest<HTMLElement>(KEYS_HOME);
        openPickerButton(dialog)?.click(); // its own toggle closes it
        dialog?.focus({ preventScroll: true });
      });
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointermove', onPointer, { capture: true, passive: true });
    window.addEventListener('pointerdown', onPointer, { capture: true, passive: true });
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointermove', onPointer, true);
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [frame]);
}

/** The black player area while the post is still being fetched, or when there is no post to play. */
export function PlayerPlaceholder({ busy }: { busy: boolean }) {
  return (
    <div aria-hidden className="grid h-full place-items-center p-3">
      {busy && <div className={`h-3/4 w-48 max-w-full bg-white/10 motion-safe:animate-pulse ${frameLook}`} />}
    </div>
  );
}

/** Instagram's embedded page for one post, in a 9:16 box as tall as the area allows. */
function EmbedFrame({ post }: { post: PostDetail }) {
  const [loaded, setLoaded] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  useKeyboardBackFromFrame(frame);
  const owner = post.ownerUsername ? `@${post.ownerUsername}` : 'an unknown account';
  return (
    <div
      className="relative"
      // The area is a size container: the box is as tall as it, as wide as 9:16 makes it (but not narrower than
      // Instagram's page can lay itself out in), and never wider than the area.
      style={{ height: '100cqh', width: `min(100cqw, max(${MIN_FRAME_WIDTH}px, calc(100cqh * 9 / 16)))` }}
    >
      {!loaded && <div aria-hidden className={`absolute inset-0 bg-white/10 motion-safe:animate-pulse ${frameLook}`} />}
      <iframe
        ref={frame}
        src={embedUrl(post.kind, post.shortcode)}
        title={`Instagram post by ${owner}`}
        allow={ALLOW}
        sandbox={SANDBOX}
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        className={`absolute inset-0 size-full border-0 [color-scheme:light] motion-safe:transition-opacity ${frameLook} ${
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </div>
  );
}

/**
 * Instagram's embed, with the line that says why the app's own player is not playing the post. A countdown in the
 * line follows the clock.
 */
function EmbedFallback({ post, line, ticking }: { post: PostDetail; line: (nowMs: number) => string; ticking: boolean }) {
  const now = useNow(CLOCK_TICK_MS, ticking);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={playerArea}>
        <EmbedFrame key={post.id} post={post} />
      </div>
      <p className={lineUnder}>
        {line(now)} <InstagramLink url={post.url} />
      </p>
    </div>
  );
}

type PostPlayerProps = {
  post: PostDetail;
  /** The post's last video played to its end (the app's own player only: the embed does not say). */
  onEnded?: () => void;
  /** A video is playing, every few seconds: for the activity ping. */
  onPlaying?: () => void;
  /** Lets the key handler step through a carousel's slides. */
  handle?: Ref<PlayerHandle>;
  /** Fresh links come through the post's saved-feed page (triage over a list newest saved first, as the feed is). */
  feed?: boolean;
};

/**
 * Plays one post, as the server says it can (see Playback): in the app's own player, streamed from Instagram's CDN
 * through the server (private posts included), when it has fresh links or can get them; otherwise in Instagram's
 * embed, loaded by the browser from instagram.com, which plays public posts only, with a line under it that says why;
 * and a post Instagram no longer shows says so. Every state has words and the way to the post on Instagram.
 *
 * This is the only place that knows how a post is played; the popup and triage give it the post and what to do when
 * its video ends.
 */
export function PostPlayer({ post, onEnded, onPlaying, handle, feed = false }: PostPlayerProps) {
  const playback = usePlayback(post.id, { feed });
  const data: Playback | undefined = playback.data;
  if (data === undefined) {
    if (!playback.isError) return <PlayerPlaceholder busy />;
    const why = errorMessage(playback.error);
    return <EmbedFallback post={post} ticking={false} line={() => `The app's player could not start — ${why}`} />;
  }
  if (data.source === 'embed') {
    const ticking = data.reason === 'budget' || data.reason === 'rate_limited';
    return <EmbedFallback post={post} ticking={ticking} line={(now) => playbackLine(data, now)} />;
  }
  let content: ReactNode;
  if (data.source === 'unavailable')
    content = (
      <div className="flex flex-col items-center gap-3 text-center text-sm">
        <p className="text-base font-medium text-white/90">{data.message}</p>
        <p className="text-white/60">Instagram no longer shows this post, or hides it from your account.</p>
        <InstagramLink url={post.url} />
      </div>
    );
  else
    content = (
      <NativePlayer key={post.id} items={data.items} onEnded={onEnded} onPlaying={onPlaying} handle={handle} postUrl={post.url} />
    );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={playerArea}>{content}</div>
    </div>
  );
}
