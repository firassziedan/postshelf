import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { LABEL_COLORS } from '../../../shared/types.ts';
import type { Folder, Label, LibraryQuery, SidebarCounts } from '../../../shared/types.ts';
import {
  useCreateFolder,
  useCreateLabel,
  useDeleteFolder,
  useDeleteLabel,
  useFolders,
  useLabels,
  useUpdateFolder,
  useUpdateLabel,
} from '../api/hooks.ts';
import { libraryLink } from '../lib/libraryLink.ts';
import { errorMessage } from '../queryClient.ts';
import { ColorSwatches } from './ColorSwatches.tsx';
import { FolderIcon, MoreIcon, PlusIcon } from './icons.tsx';
import { NameForm, inputClass } from './NameForm.tsx';
import { Popover } from './Popover.tsx';
import { countClass, rowClass } from './sidebarStyles.ts';

type SectionProps = { query: LibraryQuery; counts?: SidebarCounts; inLibrary: boolean };

export function Heading({ children }: { children: ReactNode }) {
  return <h3 className="ps-3 pe-3 pt-6 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">{children}</h3>;
}

const addButtonClass =
  'flex w-full items-center gap-2.5 rounded-lg ps-3 pe-3 py-1.5 text-start text-sm text-muted hover:bg-raised hover:text-fg pointer-coarse:min-h-11';

/** The confirmation's two buttons: small beside a mouse, 44 px tall on a touch screen. */
const confirmButtonClass = 'rounded-md py-1 text-xs pointer-coarse:min-h-11 pointer-coarse:px-3 pointer-coarse:text-sm';

type MenuProps = {
  /** "folder" or "label", for the wording. */
  noun: string;
  name: string;
  /** How many posts it holds. */
  count: number;
  onRename: () => void;
  onDelete: () => Promise<unknown>;
};

/** The "⋯" button at the end of a row: rename, or delete after a confirmation. */
function ItemMenu({ noun, name, count, onRename, onDelete }: MenuProps) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const close = () => {
    setOpen(false);
    setConfirming(false);
    setError(undefined);
  };
  const item = 'w-full rounded-md ps-2 pe-2 py-1.5 text-start hover:bg-raised pointer-coarse:min-h-11';

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={`Options for ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        // With a mouse it waits for hover or focus. A touch screen has neither (a tap on the row follows its link and closes
        // the drawer), so there it always shows, larger: it is the only way to rename, recolor or delete on a phone.
        className={`absolute end-1 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted hover:bg-line hover:text-fg focus-visible:visible group-hover:visible group-focus-within:visible pointer-coarse:[visibility:inherit] pointer-coarse:end-0.5 pointer-coarse:size-9 ${open ? 'visible' : 'invisible'}`}
      >
        <MoreIcon />
      </button>
      {open && (
        <Popover anchor={button} onClose={close} label={`Options for ${name}`} align="end">
          {confirming ? (
            <div className="flex flex-col gap-2 p-2">
              <p>
                Delete the {noun} “<bdi dir="auto">{name}</bdi>”?{' '}
                <span className="text-muted">
                  {count > 0
                    ? `It is taken off ${count.toLocaleString()} ${count === 1 ? 'post' : 'posts'}; the posts stay in your library.`
                    : 'No posts are in it.'}
                </span>
              </p>
              {error && (
                <p role="alert" className="text-xs text-danger">
                  {error}
                </p>
              )}
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  autoFocus
                  onClick={close}
                  className={`${confirmButtonClass} px-2 text-muted hover:bg-raised hover:text-fg`}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => onDelete().then(close, (err: unknown) => setError(errorMessage(err)))}
                  className={`${confirmButtonClass} bg-danger px-2.5 font-medium text-canvas`}
                >
                  Delete
                </button>
              </div>
            </div>
          ) : (
            <div role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  close();
                  onRename();
                }}
                className={item}
              >
                {noun === 'label' ? 'Rename or recolor…' : 'Rename…'}
              </button>
              <button type="button" role="menuitem" onClick={() => setConfirming(true)} className={`${item} text-danger`}>
                Delete…
              </button>
            </div>
          )}
        </Popover>
      )}
    </>
  );
}

type RowProps = {
  to: ReturnType<typeof libraryLink>;
  active: boolean;
  lead: ReactNode;
  name: string;
  count: number | undefined;
  menu: ReactNode;
};

/**
 * A folder or label in the list: a link that filters the library, with its count and its options menu.
 * Choosing one shows all of its posts (the view becomes "All", since the count beside it counts every post);
 * a view chosen afterwards narrows within it.
 */
function CollectionRow({ to, active, lead, name, count, menu }: RowProps) {
  return (
    <div className="group relative">
      {/* The end padding keeps the count clear of the ⋯ button, which is larger on a touch screen. */}
      <Link to={to} aria-current={active ? 'true' : undefined} className={`${rowClass(active)} pe-8 pointer-coarse:pe-11`}>
        {lead}
        <bdi dir="auto" title={name} className="min-w-0 truncate">
          {name}
        </bdi>
        <span className={`${countClass} group-hover:invisible group-focus-within:invisible`}>{count?.toLocaleString()}</span>
      </Link>
      {menu}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------------------------------

/** Creates a folder, or renames `folder` and changes its emoji. */
function FolderForm({ folder, onDone }: { folder?: Folder; onDone: () => void }) {
  const create = useCreateFolder();
  const update = useUpdateFolder();
  const [emoji, setEmoji] = useState(folder?.emoji ?? '');
  return (
    <NameForm
      initialName={folder?.name}
      placeholder="Folder name"
      submitLabel={folder ? 'Save' : 'Add'}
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
        const body = { name, emoji: emoji.trim() || null };
        await (folder ? update.mutateAsync({ id: folder.id, ...body }) : create.mutateAsync(body));
        onDone();
      }}
      onCancel={onDone}
    />
  );
}

export function FolderSection({ query, counts, inLibrary }: SectionProps) {
  const folders = useFolders().data;
  const remove = useDeleteFolder();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number>();

  return (
    <section aria-label="Folders">
      <Heading>Folders</Heading>
      <ul className="flex flex-col gap-0.5">
        {folders?.map((folder) => {
          if (editing === folder.id)
            return (
              <li key={folder.id}>
                <FolderForm folder={folder} onDone={() => setEditing(undefined)} />
              </li>
            );
          const active = inLibrary && query.folderId === folder.id;
          const count = counts?.folders[folder.id];
          return (
            <li key={folder.id}>
              <CollectionRow
                to={libraryLink(active ? { ...query, folderId: null } : { ...query, view: 'all', folderId: folder.id })}
                active={active}
                lead={
                  folder.emoji ? (
                    <span aria-hidden className="w-4 shrink-0 text-center">
                      {folder.emoji}
                    </span>
                  ) : (
                    <FolderIcon className="size-4 text-muted" />
                  )
                }
                name={folder.name}
                count={count}
                menu={
                  <ItemMenu
                    noun="folder"
                    name={folder.name}
                    count={count ?? 0}
                    onRename={() => setEditing(folder.id)}
                    onDelete={async () => {
                      await remove.mutateAsync(folder.id);
                      // A deleted folder cannot stay in the URL as a filter.
                      if (query.folderId === folder.id) navigate(libraryLink({ ...query, folderId: null }), { replace: true });
                    }}
                  />
                }
              />
            </li>
          );
        })}
      </ul>
      {adding ? (
        <FolderForm onDone={() => setAdding(false)} />
      ) : (
        <button type="button" onClick={() => setAdding(true)} className={addButtonClass}>
          <PlusIcon />
          New folder
        </button>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------------------------------

/** Creates a label, or renames and recolors `label`. */
function LabelForm({ label, onDone }: { label?: Label; onDone: () => void }) {
  const create = useCreateLabel();
  const update = useUpdateLabel();
  const [color, setColor] = useState<string>(label?.color ?? LABEL_COLORS[0]);
  return (
    <NameForm
      initialName={label?.name}
      placeholder="Label name"
      submitLabel={label ? 'Save' : 'Add'}
      below={<ColorSwatches value={color} onChange={setColor} />}
      onSubmit={async (name) => {
        await (label ? update.mutateAsync({ id: label.id, name, color }) : create.mutateAsync({ name, color }));
        onDone();
      }}
      onCancel={onDone}
    />
  );
}

export function LabelSection({ query, counts, inLibrary }: SectionProps) {
  const labels = useLabels().data;
  const remove = useDeleteLabel();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number>();

  return (
    <section aria-label="Labels">
      <Heading>Labels</Heading>
      <ul className="flex flex-col gap-0.5">
        {labels?.map((label) => {
          if (editing === label.id)
            return (
              <li key={label.id}>
                <LabelForm label={label} onDone={() => setEditing(undefined)} />
              </li>
            );
          const active = inLibrary && query.labelIds.includes(label.id);
          const count = counts?.labels[label.id];
          return (
            <li key={label.id}>
              <CollectionRow
                to={libraryLink(
                  active
                    ? { ...query, labelIds: query.labelIds.filter((id) => id !== label.id) }
                    : { ...query, view: 'all', labelIds: [label.id] },
                )}
                active={active}
                lead={<span aria-hidden className="mx-[3px] size-2.5 shrink-0 rounded-full" style={{ backgroundColor: label.color }} />}
                name={label.name}
                count={count}
                menu={
                  <ItemMenu
                    noun="label"
                    name={label.name}
                    count={count ?? 0}
                    onRename={() => setEditing(label.id)}
                    onDelete={async () => {
                      await remove.mutateAsync(label.id);
                      if (query.labelIds.includes(label.id))
                        navigate(libraryLink({ ...query, labelIds: query.labelIds.filter((id) => id !== label.id) }), { replace: true });
                    }}
                  />
                }
              />
            </li>
          );
        })}
      </ul>
      {adding ? (
        <LabelForm onDone={() => setAdding(false)} />
      ) : (
        <button type="button" onClick={() => setAdding(true)} className={addButtonClass}>
          <PlusIcon />
          New label
        </button>
      )}
    </section>
  );
}
