import { useState } from 'react';
import { LABEL_COLORS } from '../../../shared/types.ts';
import { useBulk, useCreateLabel, useLabels, useSetPostLabel } from '../api/hooks.ts';
import { ColorSwatches } from './ColorSwatches.tsx';
import { NameForm } from './NameForm.tsx';
import { PickerPopover } from './PickerPopover.tsx';
import type { PickerProps } from './PickerPopover.tsx';

/** Pick labels for a post: tick or untick to add or remove, or make a new label and add it at once. */
export function LabelPicker({ anchor, postIds, current = [], selector, bulkMode = 'add', onDone }: PickerProps) {
  const labels = useLabels();
  const setLabel = useSetPostLabel();
  const bulk = useBulk();
  const createLabel = useCreateLabel();
  const [color, setColor] = useState<string>(LABEL_COLORS[0]);

  const apply = (labelId: number, on: boolean) => {
    if (selector)
      // `mutateAsync`, not `mutate(…, { onSuccess })`: that callback is dropped when this picker has been
      // dismissed while the request ran, and the caller must still hear that the posts changed. A failure
      // is reported by the query client (a toast), so there is nothing to do with it here.
      bulk
        .mutateAsync({ selector, action: { type: on ? 'addLabel' : 'removeLabel', labelId } })
        .then((result) => onDone(result), () => {});
    else for (const postId of postIds) setLabel.mutate({ postId, labelId, on });
  };

  const ticked = selector ? undefined : new Set(current);
  return (
    <PickerPopover
      anchor={anchor}
      label="Labels"
      items={(labels.data ?? []).map((l) => ({
        id: l.id,
        name: l.name,
        lead: <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: l.color }} />,
      }))}
      ticked={ticked}
      empty={labels.isError ? 'Could not load labels' : labels.isPending ? 'Loading…' : 'No labels yet'}
      busy={bulk.isPending}
      onPick={(id) => apply(id, ticked ? !ticked.has(id) : bulkMode === 'add')}
      onClose={() => onDone()}
      create={
        selector && bulkMode === 'remove'
          ? undefined
          : {
              prompt: 'New label…',
              form: (done) => (
                <NameForm
                  placeholder="Label name"
                  below={<ColorSwatches value={color} onChange={setColor} />}
                  onSubmit={async (name) => {
                    const label = await createLabel.mutateAsync({ name, color });
                    apply(label.id, true);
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
