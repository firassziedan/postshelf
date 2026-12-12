import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { solidButton } from './importUi.tsx';
import { UploadIcon } from './icons.tsx';

const code = 'rounded bg-raised ps-1 pe-1 font-mono text-[0.85em] text-fg';

const carriesFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');

type Props = {
  onFiles: (files: File[]) => void;
  /** Put the keyboard on "Choose file", for a zone that comes back after an attempt ended. */
  focusButton: boolean;
};

/**
 * Where an export is dropped, or chosen with the file picker. A ZIP and JSON files are both fine. A file
 * dropped beside the zone is refused by the app shell's window-level guard, which leaves alone what this
 * zone has taken (its handlers run first and call `preventDefault`).
 */
export function ImportDropZone({ onFiles, focusButton }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [over, setOver] = useState(false);

  useEffect(() => {
    if (focusButton) button.current?.focus();
    // Only when the zone appears: later renders must not take the keyboard back.
  }, []);

  return (
    <div
      role="group"
      aria-label="Choose an export file"
      onDragEnter={(e) => {
        if (carriesFiles(e)) setOver(true);
      }}
      onDragOver={(e) => {
        if (!carriesFiles(e)) return;
        e.preventDefault(); // without this the browser refuses the drop
        setOver(true);
      }}
      onDragLeave={(e) => {
        // Moving over the zone's own children also leaves the zone; only leaving it altogether counts.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        setOver(false);
        onFiles(Array.from(e.dataTransfer.files));
      }}
      className={`flex flex-col items-center gap-3 rounded-xl border-2 border-dashed ps-6 pe-6 py-10 text-center motion-safe:transition-colors ${
        over ? 'border-accent bg-accent/10' : 'border-line bg-surface'
      }`}
    >
      <span className="grid size-14 place-items-center rounded-2xl bg-accent/10 text-accent ring-1 ring-accent/20">
        <UploadIcon className="size-6" />
      </span>
      <p className="text-base font-medium">Drop your export here</p>
      <p className="max-w-md text-sm text-muted">
        <code className={code}>saved_posts.json</code>, or the whole ZIP that Instagram sent you. A ZIP is opened in
        your browser and only the saved posts in it are uploaded.
      </p>
      <button type="button" onClick={() => input.current?.click()} ref={button} className={solidButton}>
        Choose file
      </button>
      <input
        ref={input}
        type="file"
        accept=".json,.zip"
        multiple
        hidden
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          // So that choosing the same file again (after discarding it, say) is a change too.
          e.target.value = '';
        }}
      />
    </div>
  );
}
