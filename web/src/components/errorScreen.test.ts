import './testTsx.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock, test } from 'node:test';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { card } from '../api/testFixtures.ts';

// The error screen, rendered with react-dom/server. Server rendering does not run error boundaries (a child that
// throws makes renderToString throw), so the boundary's parts are tried one by one: what the fallback shows, the state
// an error leads to, what a failed screen draws in place of the app, and that a screen with no error draws the app.

const { ErrorFallback, ErrorScreen } = await import('./ErrorScreen.tsx');

const nothing = () => {};
const owner = 'chef_ali';
const caption = 'وصفة سهلة للعشاء';
const post = card(42, { ownerUsername: owner, captionPreview: caption });
/** A part of the app that shows a post, standing in for the page the error came from. */
const PostLine = () => createElement('p', null, `${post.ownerUsername}: ${post.captionPreview}`);

test('the fallback says something went wrong and offers a Reload button, as an alert', () => {
  const html = renderToString(createElement(ErrorFallback, { onReload: nothing }));
  assert.match(html, /<h1[^>]*>Something went wrong<\/h1>/);
  assert.match(html, /<button type="button"[^>]*>Reload<\/button>/);
  assert.match(html, /role="alert"/);
});

test('an error turns the screen to its fallback', () => {
  assert.deepEqual(ErrorScreen.getDerivedStateFromError(), { failed: true });
});

test('a failed screen draws the fallback in place of the app, with nothing of the library in it', () => {
  const screen = new ErrorScreen({ children: createElement(PostLine) });
  screen.state = ErrorScreen.getDerivedStateFromError();
  const html = renderToString(screen.render() as ReactNode);
  assert.match(html, /Something went wrong/);
  for (const shown of [owner, caption, post.shortcode]) assert.ok(!html.includes(shown), shown);
});

test('with no error the screen draws the app and nothing else', () => {
  const app = renderToString(createElement(PostLine));
  assert.equal(renderToString(createElement(ErrorScreen, null, createElement(PostLine))), app);
});

test('a caught error is written to the console with the stack of the part that failed', () => {
  const logged = mock.method(console, 'error', nothing);
  try {
    const error = new Error('broken');
    new ErrorScreen({ children: null }).componentDidCatch(error, { componentStack: '\n    at PostLine' });
    assert.deepEqual(logged.mock.calls.map((call) => call.arguments), [[error, '\n    at PostLine']]);
  } finally {
    logged.mock.restore();
  }
});

test('the app is mounted inside the error screen, and the error screen inside the lock gate (A14)', () => {
  const main = readFileSync(new URL('../main.tsx', import.meta.url), 'utf8');
  const tree = /<AuthGate auth=\{auth\}>\s*<ErrorScreen>\s*<BrowserRouter>\s*<App \/>\s*<\/BrowserRouter>\s*<\/ErrorScreen>/;
  assert.match(main, tree);
});
