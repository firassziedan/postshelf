import { useId } from 'react';

type LogoProps = {
  className?: string;
  title?: string;
};

/** The app's logo (a play button on a bookmark, on a violet gradient): sized by `className`, decorative unless given a `title`. */
export function Logo({ className, title }: LogoProps) {
  // Each logo on the page names its own gradient: two with one id would both paint the first one's.
  const gradient = useId();
  return (
    <svg
      viewBox="0 0 64 64"
      className={className}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
    >
      {title && <title>{title}</title>}
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#5b47f0" />
          <stop offset="1" stopColor="#c13fd6" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14" fill={`url(#${gradient})`} />
      <path d="M20 12h24a4 4 0 0 1 4 4v36l-16-10-16 10V16a4 4 0 0 1 4-4z" fill="#fff" />
      <path d="M28 20l12 7-12 7z" fill={`url(#${gradient})`} />
    </svg>
  );
}
