import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyIgnored } from './postNavigation.ts';
import { isShutOut, shutOut } from './shutOut.ts';

// The lock's veil shutting out the rest of the page (A14), with small stand-ins for the DOM's elements and for a
// MutationObserver watching the body's children.

/** An element as the sweep and `closest` see it: its attributes, its parent and its children. */
class El {
  readonly attributes = new Map<string, string>();
  readonly children: El[] = [];
  parent: El | null = null;
  constructor(attributes: Record<string, string> = {}) {
    for (const [name, value] of Object.entries(attributes)) this.attributes.set(name, value);
  }
  append(...children: El[]): this {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
    return this;
  }
  contains(other: El): boolean {
    for (let at: El | null = other; at !== null; at = at.parent) if (at === this) return true;
    return false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  /** Only the `[name]` selectors the code asks for. */
  closest(selector: string): El | null {
    const name = /^\[([a-z-]+)\]$/.exec(selector)?.[1];
    assert.ok(name, `an attribute selector: ${selector}`);
    for (let at: El | null = this; at !== null; at = at.parent) if (at.hasAttribute(name)) return at;
    return null;
  }
}

/**
 * `document.body` holding the app's root, the veil inside it, and a portal (the post popup), plus the watcher the sweep
 * asks for. `mount` adds a child to the body as a portal does and tells the watcher, while one is watching.
 */
function page() {
  const veil = new El();
  const root = new El({ id: 'root' }).append(new El().append(veil));
  const popup = new El({ role: 'dialog' });
  const body = new El().append(root, popup);
  let watcher: (() => void) | null = null;
  const watched: El[] = [];
  const observe = (node: El, changed: () => void) => {
    watched.push(node);
    watcher = changed;
    return () => {
      watcher = null;
    };
  };
  const mount = (child: El) => {
    body.append(child);
    watcher?.();
    return child;
  };
  return { body, root, veil, popup, observe, mount, watched };
}

const inert = (el: El) => el.hasAttribute('inert');

test('while veiled, every child of the body is inert but the one that holds the veil', () => {
  const p = page();
  const picker = p.mount(new El());
  shutOut(p.body, p.veil, p.observe);
  assert.deepEqual([inert(p.popup), inert(picker)], [true, true], 'the portals open before the veil went up');
  assert.equal(inert(p.root), false, 'the veil must stay in use');
  assert.deepEqual(p.watched, [p.body], 'and the body is watched for more');
});

test('a portal mounted while veiled is made inert too; one mounted after the veil lifts is not', () => {
  const p = page();
  const lift = shutOut(p.body, p.veil, p.observe);
  const late = p.mount(new El({ role: 'dialog' })); // browser Back to /p/<code> under the veil
  assert.equal(inert(late), true);
  lift();
  assert.equal(inert(late), false);
  const after = p.mount(new El());
  assert.equal(inert(after), false, 'the body is no longer watched');
});

test('lifting the veil gives back only what it made inert: a child inert already stays inert', () => {
  const p = page();
  const asleep = p.mount(new El({ inert: '' }));
  const lift = shutOut(p.body, p.veil, p.observe);
  const lateAsleep = p.mount(new El({ inert: '' }));
  lift();
  assert.deepEqual([inert(p.popup), inert(p.root)], [false, false]);
  assert.deepEqual([inert(asleep), inert(lateAsleep)], [true, true], 'inert before the sweep, and after it');
});

test('a portal that takes the focus as it mounts under the veil gives it to the veil as it goes inert', () => {
  const p = page();
  let focused: El | null = p.veil; // the veil's Try again
  let backs = 0;
  const focus = {
    active: () => focused,
    back: () => {
      backs += 1;
      focused = p.veil;
    },
  };
  shutOut(p.body, p.veil, p.observe, focus);
  assert.equal(backs, 0, 'the focus is on the veil, outside what the sweep made inert: left there');
  // Browser Back to /p/<code>: the popup mounts and moves the focus to its close button before the watcher hears of it.
  const close = new El();
  focused = close;
  p.mount(new El({ role: 'dialog' }).append(close));
  assert.deepEqual([backs, focused], [1, p.veil]);
  focused = null;
  p.mount(new El());
  assert.equal(backs, 1, 'a portal that did not take it: the focus is left where it is');
});

test('a portal that had the focus as the veil went up gives it to the veil too', () => {
  const p = page();
  const close = new El();
  p.popup.append(close);
  let backs = 0;
  shutOut(p.body, p.veil, p.observe, { active: () => close, back: () => void (backs += 1) });
  assert.equal(backs, 1);
});

/** A key press with none of the marks that make a viewer leave it alone. */
const plainKey = { repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false };

test('a viewer under anything inert is out of use for its keys; one that is not, or none, is in use', () => {
  const p = page();
  const viewer = new El();
  p.popup.append(new El().append(viewer));
  assert.deepEqual([isShutOut(viewer), keyIgnored(plainKey, viewer)], [false, false]);
  shutOut(p.body, p.veil, p.observe);
  assert.equal(isShutOut(viewer), true, 'the veil is over the popup it sits in');
  assert.equal(keyIgnored(plainKey, viewer), true, 'so its shortcut keys leave every key alone');
  assert.deepEqual([isShutOut(p.veil), keyIgnored(plainKey, p.veil)], [false, false]);
  assert.deepEqual([isShutOut(null), keyIgnored(plainKey, null)], [false, false], 'no viewer mounted');
});
