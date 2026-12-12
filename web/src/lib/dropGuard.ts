/** What the guard reads from a drag event (a DragEvent, or a stand-in in tests). */
type DragLike = {
  type: string;
  defaultPrevented: boolean;
  dataTransfer: { types: readonly string[]; dropEffect: DataTransfer['dropEffect'] } | null;
  preventDefault(): void;
};

/**
 * For window `dragover` and `drop` listeners: a file dragged anywhere that no drop zone took it (a zone's own
 * handler runs first and calls `preventDefault`) is refused, with a "cannot drop here" cursor. Left to the
 * browser, a file dropped a few pixels beside the import zone would replace the app with the file itself.
 * Text and links being dragged are not touched.
 */
export function refuseStrayFileDrop(e: DragLike): void {
  if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  if (e.type === 'dragover') e.dataTransfer.dropEffect = 'none';
}
