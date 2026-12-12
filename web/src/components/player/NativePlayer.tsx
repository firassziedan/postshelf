import { useImperativeHandle, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode, Ref } from 'react';
import type { PlaybackItem } from '../../../../shared/instagram.ts';
import { lastVideoIndex, stepIndex, swipeStep } from '../../lib/carousel.ts';
import { ExternalIcon } from '../icons.tsx';
import { CarouselControls } from './CarouselControls.tsx';

/** What the popup's (or triage's) key handler can do with the player: Shift+← and Shift+→ step through the slides. */
export type PlayerHandle = { stepItem(delta: 1 | -1): void };

/** The most often `onPlaying` is called while a video plays; the activity ping it feeds is throttled to 30 s itself. */
const PLAYING_EVERY_MS = 5000;
/** A pointer that goes down this close to a video's bottom edge is on its controls (the seek bar): not a swipe. */
const CONTROLS_PX = 72;

/** Open on Instagram, as a link to a new tab: the way out of every state where the player cannot show the post. */
export function InstagramLink({ url }: { url: string }) {
  if (url === '') return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 whitespace-nowrap text-white/90 underline underline-offset-2 hover:text-white"
    >
      Open on Instagram
      <ExternalIcon className="size-3" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

type NativePlayerProps = {
  /** The post's slides in carousel order: one for a photo or a video. */
  items: PlaybackItem[];
  /** The post's last video (in carousel order) played to its end. Never for a post of photos only. */
  onEnded?: () => void;
  /** A video is playing: called on its time updates, at most every few seconds. */
  onPlaying?: () => void;
  /** Lets the popup's key handler step through the slides. */
  handle?: Ref<PlayerHandle>;
  /** The post on Instagram, for a slide that cannot be loaded. */
  postUrl: string;
};

/**
 * The app's own player: the slide shown, as a `<video>` with the browser's controls (it starts by itself and never
 * loops) or an `<img>`, in a box of the slide's shape as large as the area allows. A carousel adds ‹ › buttons, a
 * `2 / 5` counter and swipes. Only the slide shown is in the page, so nothing else is loaded or holds a connection.
 * A slide that cannot be loaded says so, with the way to Instagram. The area must be a size container (it is sized in
 * `cq` units).
 */
export function NativePlayer({ items, onEnded, onPlaying, handle, postUrl }: NativePlayerProps) {
  const count = items.length;
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState<ReadonlySet<number>>(() => new Set());
  const step = (delta: number) => setIndex((i) => stepIndex(i, delta, count));
  useImperativeHandle(handle, () => ({ stepItem: step }));

  const lastVideo = lastVideoIndex(items);
  const lastPlaying = useRef(-Infinity);
  const notePlaying = () => {
    const now = performance.now();
    if (now - lastPlaying.current < PLAYING_EVERY_MS) return;
    lastPlaying.current = now;
    onPlaying?.();
  };

  // A swipe across the slide (not one along a video's controls) shows the next or the previous slide.
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null);
  const onPointerDown = (e: ReactPointerEvent) => {
    const target = e.target;
    const onControls = target instanceof HTMLVideoElement && e.clientY > target.getBoundingClientRect().bottom - CONTROLS_PX;
    swipe.current = count > 1 && !onControls ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;
  };
  const onPointerUp = (e: ReactPointerEvent) => {
    const start = swipe.current;
    swipe.current = null;
    if (start !== null && start.id === e.pointerId) {
      const delta = swipeStep(e.clientX - start.x, e.clientY - start.y);
      if (delta !== 0) step(delta);
    }
  };

  const item = items[Math.min(index, count - 1)];
  if (item === undefined) return null;
  const label = count > 1 ? ` ${index + 1} of ${count}` : '';
  const ratio = item.width > 0 && item.height > 0 ? `${item.width} / ${item.height}` : '9 / 16';
  const fail = () => setFailed((was) => new Set(was).add(index));

  let slide: ReactNode;
  if (failed.has(index))
    slide = (
      <div role="alert" className="flex size-full flex-col items-center justify-center gap-2 bg-white/5 p-4 text-center text-sm">
        <p className="text-white/80">
          This {item.type === 'video' ? 'video' : 'photo'} couldn't be loaded from Instagram.
        </p>
        <InstagramLink url={postUrl} />
      </div>
    );
  else if (item.type === 'video')
    slide = (
      <video
        key={index}
        src={item.src}
        poster={item.poster ?? undefined}
        controls
        autoPlay
        playsInline
        preload="auto"
        aria-label={`Video${label}`}
        onEnded={index === lastVideo ? () => onEnded?.() : undefined}
        onTimeUpdate={notePlaying}
        onError={fail}
        className="size-full bg-black object-contain"
      />
    );
  else
    slide = (
      <img
        key={index}
        src={item.src}
        alt={`Photo${label}`}
        draggable={false}
        onError={fail}
        className="size-full select-none object-contain"
      />
    );

  return (
    <div
      className="relative flex size-full touch-pan-y items-center justify-center"
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (swipe.current = null)}
    >
      {/* As wide as the area allows at the slide's shape, and never taller than the area. */}
      <div className="relative max-h-full" style={{ width: `min(100cqw, calc(100cqh * ${ratio}))`, aspectRatio: ratio }}>
        {slide}
      </div>
      {count > 1 && <CarouselControls index={index} count={count} onStep={step} />}
    </div>
  );
}
