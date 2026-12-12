/** The round buttons at either side of the player. Unavailable at an end, they stay focusable and say so. */
const sideButton =
  'absolute top-1/2 z-10 grid size-9 -translate-y-1/2 place-items-center rounded-full bg-black/55 text-2xl leading-none text-white shadow-md shadow-black/40 hover:bg-black/75 aria-disabled:cursor-default aria-disabled:opacity-30 aria-disabled:hover:bg-black/55';

type CarouselControlsProps = {
  /** The slide shown, from 0. */
  index: number;
  count: number;
  onStep: (delta: 1 | -1) => void;
};

/**
 * The carousel's ‹ › buttons and its `2 / 5` counter, over the player. The ends do not wrap round. In a right-to-left
 * page the buttons swap sides, and their arrows (mirrored by the browser, being bidi-mirrored characters) still point
 * outwards; the counter stays `2 / 5`.
 */
export function CarouselControls({ index, count, onStep }: CarouselControlsProps) {
  const atStart = index === 0;
  const atEnd = index === count - 1;
  return (
    <>
      <button
        type="button"
        aria-label="Previous item"
        title="Previous item (Shift+←)"
        aria-disabled={atStart}
        onClick={() => !atStart && onStep(-1)}
        className={`${sideButton} start-2`}
      >
        <span aria-hidden className="-mt-0.5">
          ‹
        </span>
      </button>
      <button
        type="button"
        aria-label="Next item"
        title="Next item (Shift+→)"
        aria-disabled={atEnd}
        onClick={() => !atEnd && onStep(1)}
        className={`${sideButton} end-2`}
      >
        <span aria-hidden className="-mt-0.5">
          ›
        </span>
      </button>
      <p
        aria-live="polite"
        dir="ltr"
        className="absolute end-2 top-2 z-10 rounded-full bg-black/55 px-2 py-0.5 text-xs font-medium tabular-nums text-white"
      >
        <span className="sr-only">Item </span>
        {index + 1} / {count}
      </p>
    </>
  );
}
