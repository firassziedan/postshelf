import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'rolldown/experimental';

// Lets a test import the app's components. Node runs TypeScript by stripping its types, but it does not compile JSX:
// a `.tsx` file is compiled as it loads, by the compiler Vite builds the app with (rolldown's), to React's automatic
// runtime. Imported for this effect before any component: a component is then imported with `await import(...)`,
// since a static import is loaded before this runs.

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !url.endsWith('.tsx')) return nextLoad(url, context);
    const path = fileURLToPath(url);
    const { code, errors } = transformSync(path, readFileSync(path, 'utf8'), { jsx: { runtime: 'automatic' } });
    if (errors.length > 0) throw new Error(`${path}: ${errors.map((error) => error.message).join('; ')}`);
    return { format: 'module', source: code, shortCircuit: true };
  },
});
