import { useState } from 'react';
import { useBulk, useCreateFolder, useFolders, useSetPostFolder } from '../api/hooks.ts';
import { FolderIcon } from './icons.tsx';
import { NameForm, inputClass } from './NameForm.tsx';
import { PickerPopover } from './PickerPopover.tsx';
import type { PickerProps } from './PickerPopover.tsx';

/** Pick folders for a post: tick or untick to add or remove, or make a new folder and add it at once. */
export function FolderPicker({ anchor, postIds, current = [], selector, bulkMode = 'add', onDone }: PickerProps) {
  const folders = useFolders();
  const setFolder = useSetPostFolder();
  const bulk = useBulk();
  const createFolder = useCreateFolder();
  const [emoji, setEmoji] = useState('');

  const apply = (folderId: number, on: boolean) => {
    if (selector)
      // `mutateAsync`, not `mutate(…, { onSuccess })`: that callback is dropped when this picker has been
      // dismissed while the request ran, and the caller must still hear that the posts changed. A failure
      // is reported by the query client (a toast), so there is nothing to do with it here.
      bulk
        .mutateAsync({ selector, action: { type: on ? 'addToFolder' : 'removeFromFolder', folderId } })
        .then((result) => onDone(result), () => {});
    else for (const postId of postIds) setFolder.mutate({ postId, folderId, on });
  };

  const ticked = selector ? undefined : new Set(current);
  return (
    <PickerPopover
      anchor={anchor}
      label="Folders"
      items={(folders.data ?? []).map((f) => ({
        id: f.id,
        name: f.name,
        lead: f.emoji ? (
          <span aria-hidden className="w-5 shrink-0 text-center">
            {f.emoji}
          </span>
        ) : (
          <FolderIcon className="mx-0.5 size-4 text-muted" />
        ),
      }))}
      ticked={ticked}
      empty={folders.isError ? 'Could not load folders' : folders.isPending ? 'Loading…' : 'No folders yet'}
      busy={bulk.isPending}
      onPick={(id) => apply(id, ticked ? !ticked.has(id) : bulkMode === 'add')}
      onClose={() => onDone()}
      create={
        selector && bulkMode === 'remove'
          ? undefined
          : {
              prompt: 'New folder…',
              form: (done) => (
                <NameForm
                  placeholder="Folder name"
                  leading={
                    <input
                      value={emoji}
                      onChange={(e) => setEmoji(e.target.value)}
                      aria-label="Emoji (optional)"
                      placeholder="🙂"
                      className={`${inputClass} w-11 flex-none text-center`}
                    />
                  }
                  onSubmit={async (name) => {
                    const folder = await createFolder.mutateAsync({ name, emoji: emoji.trim() || null });
                    apply(folder.id, true);
                    done();
                  }}
                  onCancel={done}
                />
              ),
            }
      }
    />
  );
}
