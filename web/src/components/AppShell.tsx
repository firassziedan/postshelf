import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router';
import { refuseStrayFileDrop } from '../lib/dropGuard.ts';
import { MenuIcon, MoonIcon, SunIcon } from './icons.tsx';
import { InstagramBanner } from './InstagramBanner.tsx';
import { ToastViewport } from './Toast.tsx';

type Theme = 'dark' | 'light';

// index.html has already put the saved theme on <html> before the first paint; the page is the source of truth.
const currentTheme = (): Theme => (document.documentElement.classList.contains('dark') ? 'dark' : 'light');

function saveTheme(theme: Theme): void {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  try {
    localStorage.setItem('theme', theme);
  } catch {
    // Storage can be blocked; the choice then only lasts until the page is reloaded.
  }
}

const THEMES: { value: Theme; name: string; Icon: typeof SunIcon }[] = [
  { value: 'light', name: 'Light', Icon: SunIcon },
  { value: 'dark', name: 'Dark', Icon: MoonIcon },
];

/** Light or dark, as a two-way switch: the one in effect is pressed. */
function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(currentTheme);
  return (
    <div role="group" aria-label="Theme" className="grid grid-cols-2 gap-1 rounded-lg bg-raised/70 p-1">
      {THEMES.map(({ value, name, Icon }) => (
        <button
          key={value}
          type="button"
          aria-pressed={theme === value}
          onClick={() => {
            saveTheme(value);
            setTheme(value);
          }}
          className="flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium text-muted hover:text-fg aria-pressed:bg-surface aria-pressed:text-fg aria-pressed:shadow-pop pointer-coarse:min-h-11"
        >
          <Icon className="size-3.5" />
          {name}
        </button>
      ))}
    </div>
  );
}

/**
 * Refuses files dropped anywhere on the page but a drop zone (see lib/dropGuard.ts), while the calling component is
 * shown: on every page, the post popup and popovers included, a file dropped beside a drop zone must not open in the tab.
 */
export function useStrayDropGuard(): void {
  useEffect(() => {
    window.addEventListener('dragover', refuseStrayFileDrop);
    window.addEventListener('drop', refuseStrayFileDrop);
    return () => {
      window.removeEventListener('dragover', refuseStrayFileDrop);
      window.removeEventListener('drop', refuseStrayFileDrop);
    };
  }, []);
}

/** The page's main area, which the skip button moves focus to. */
export const MAIN_ID = 'main';

/**
 * Moves keyboard focus past the sidebar to the main area. Focus, not a `#main` link: a hash is a router navigation, which
 * would add a history entry, close the drawer and put an extra step in the post popup's Back.
 */
export function skipToMain(): void {
  document.getElementById(MAIN_ID)?.focus();
}

/**
 * The first thing Tab reaches on every page, so a keyboard user need not go through every view, folder and label first.
 * It is out of sight until it has focus, then shows over the corner of the page (fixed, so it does not move the layout).
 */
function SkipToContent() {
  return (
    <div className="fixed start-3 top-3 z-70 max-md:top-[calc(0.75rem+env(safe-area-inset-top))]">
      <button
        type="button"
        onClick={skipToMain}
        className="sr-only rounded-lg bg-accent text-sm font-medium text-on-accent shadow-float focus:not-sr-only"
      >
        {/* The padding is on the text: `not-sr-only` sets the button's own padding to 0. */}
        <span className="block px-3 py-2 whitespace-nowrap">Skip to content</span>
      </button>
    </div>
  );
}

type AppShellProps = {
  /** The navigation column's content. The shell adds the theme toggle below it. */
  sidebar?: ReactNode;
  /** A bar above the page, when the page has one. */
  topBar?: ReactNode;
  children: ReactNode;
};

/**
 * The page frame: a sidebar, an optional top bar, and the scrolling main area. Below the `md` width the
 * sidebar is a drawer, opened by the menu button at the left of the top bar and closed again by choosing
 * something, by Escape or by tapping outside it. It also hosts the app's toasts and the Instagram paused banner (on
 * every page), and refuses files dropped anywhere but a drop zone (see lib/dropGuard.ts).
 */
export function AppShell({ sidebar, topBar, children }: AppShellProps) {
  const [navOpen, setNavOpen] = useState(false);
  const { key: locationKey } = useLocation();
  useEffect(() => {
    setNavOpen(false);
  }, [locationKey]);
  useStrayDropGuard();
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNavOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navOpen]);

  return (
    // On a phone the frame keeps its sides clear of the notch (in landscape), and the drawer and the header pad the edges
    // they touch (the insets are physical, hence pl/pr and ltr/rtl). A phone in landscape is `md` wide and gets the
    // desktop layout, so the sides are padded on any touch screen too; on a Mac the insets are 0.
    <div className="flex h-dvh bg-canvas text-fg max-md:pl-[env(safe-area-inset-left)] max-md:pr-[env(safe-area-inset-right)] pointer-coarse:pl-[env(safe-area-inset-left)] pointer-coarse:pr-[env(safe-area-inset-right)]">
      <SkipToContent />
      {/* Over everything in the page but the drawer (z-40): no part of the header or top bar is positioned, and the
          lists' sticky header is z-20. A plain 50% black hardly shows over the dark theme's near-black bars, so it is
          darker, blurs what is under it, and fades in, like the popup's and the filters sheet's. */}
      {navOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 backdrop-blur-xs motion-safe:animate-scrim-in md:hidden"
          onClick={() => setNavOpen(false)}
          aria-hidden
        />
      )}
      <aside
        id="app-sidebar"
        className={`flex w-60 shrink-0 flex-col border-e border-line bg-surface max-md:fixed max-md:inset-y-0 max-md:start-0 max-md:z-40 max-md:w-72 max-md:shadow-2xl max-md:pt-[env(safe-area-inset-top)] max-md:pb-[env(safe-area-inset-bottom)] max-md:ltr:pl-[env(safe-area-inset-left)] max-md:rtl:pr-[env(safe-area-inset-right)] motion-safe:max-md:transition-[transform,visibility] ${
          navOpen ? '' : 'max-md:invisible max-md:ltr:-translate-x-full max-md:rtl:translate-x-full'
        }`}
      >
        <div className="min-h-0 flex-1 overflow-y-auto">{sidebar}</div>
        <div className="p-3 pt-2">
          <ThemeToggle />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <InstagramBanner />
        {/* Top-aligned, so the menu button stays level with the bar's first row when the filter chips wrap under it. */}
        <header className={`shrink-0 items-start gap-2 border-b border-line bg-surface/80 backdrop-blur-xl ps-3 pe-4 py-2.5 md:ps-5 md:pe-5 max-md:pt-[calc(0.5rem+env(safe-area-inset-top))] ${topBar ? 'flex' : 'flex md:hidden'}`}>
          <button
            type="button"
            onClick={() => setNavOpen((open) => !open)}
            aria-label="Menu"
            aria-expanded={navOpen}
            aria-controls="app-sidebar"
            className="grid size-9 shrink-0 place-items-center rounded-lg text-muted hover:bg-raised hover:text-fg md:hidden tap-target"
          >
            <MenuIcon className="size-5" />
          </button>
          <div className="min-w-0 flex-1">{topBar}</div>
        </header>
        {/* Focusable by script only (tabIndex -1): where focus goes when the thing that had it has gone, such as a closed
            post popup, and where the skip button sends it. It never scrolls sideways: a child too wide for a phone (a long
            line that cannot wrap) is cut off rather than making the whole page pan. Popovers and toasts are drawn
            outside it, and the lists' sticky headers stick within their own scrolling boxes, so nothing is clipped. */}
        <main id={MAIN_ID} tabIndex={-1} className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto outline-none!">
          {children}
        </main>
      </div>
      <ToastViewport />
    </div>
  );
}
