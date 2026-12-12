import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { BridgeState } from '../../../../shared/instagram.ts';
import { usePairingCode, useRegeneratePairing } from '../../api/instagram.ts';
import { accountLine, bridgeLine, tabLine } from '../../lib/instagramCopy.ts';
import { loopbackAddress, secureContext } from '../../lib/secureContext.ts';
import { errorMessage } from '../../queryClient.ts';
import { card, outlineButton, solidButton } from '../importUi.tsx';

const API_PORT = '4317';
const DEV_SERVER_PORT = '5173';
const COPIED_FOR_MS = 2000;

/**
 * What a page on plain http (a phone over Wi-Fi) shows instead of the pairing code, which only this computer gets (L6), with
 * this computer's own address (L13).
 */
const pairOnTheMac = (address: string) => `Pair PostShelf Bridge on the computer this dashboard runs on, at ${address}.`;

/** Where the last setup step finds the code: below it, or on a page on plain http, on the computer, at its address (L11). */
const PASTE = {
  below: 'paste the code below',
  onTheMac: (address: string) => `paste the code from Settings at ${address} on the computer this dashboard runs on`,
};

/**
 * The port PostShelf Bridge must use: the dashboard server's, which is this page's own unless the page comes from the dev
 * server (5173), which only proxies to the API on 4317.
 */
function serverPort(): string {
  const { port } = window.location;
  return port === '' || port === DEV_SERVER_PORT ? API_PORT : port;
}

const Code = ({ children }: { children: ReactNode }) => (
  <code dir="ltr" className="rounded bg-raised ps-1 pe-1 py-0.5 font-mono text-[0.85em]">
    {children}
  </code>
);

/** The pairing code, with Copy, and New code behind a confirmation (a new code disconnects the extension). */
function PairingCode() {
  const pairing = usePairingCode();
  const regenerate = useRegeneratePairing();
  const codeRef = useRef<HTMLElement>(null);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'selected'>('idle');
  const [confirming, setConfirming] = useState(false);
  const [renewed, setRenewed] = useState(false);

  useEffect(() => {
    if (copy !== 'copied') return;
    const timer = setTimeout(() => setCopy('idle'), COPIED_FOR_MS);
    return () => clearTimeout(timer);
  }, [copy]);

  const code = pairing.data?.code;
  async function copyCode() {
    if (code === undefined) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopy('copied');
    } catch {
      // No clipboard access (an insecure origin, or the browser said no): select the code for a manual copy.
      if (codeRef.current) window.getSelection()?.selectAllChildren(codeRef.current);
      setCopy('selected');
    }
  }
  function makeNewCode() {
    regenerate.mutate(undefined, {
      onSuccess: () => {
        setConfirming(false);
        setRenewed(true);
        setCopy('idle');
      },
    });
  }

  if (pairing.isPending) return <p className="text-sm text-muted">Loading the pairing code…</p>;
  if (pairing.isError)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
        <span className="wrap-anywhere">Could not load the pairing code: {errorMessage(pairing.error)}</span>
        <button type="button" onClick={() => void pairing.refetch()} className={outlineButton}>
          Try again
        </button>
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      <span id="pairing-code-label" className="text-xs font-medium text-muted">
        Pairing code
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <code
          ref={codeRef}
          dir="ltr"
          aria-labelledby="pairing-code-label"
          className="min-w-0 rounded-md border border-line bg-canvas ps-3 pe-3 py-1.5 font-mono text-base tracking-wide break-all select-all"
        >
          {code}
        </code>
        <button type="button" onClick={() => void copyCode()} className={outlineButton}>
          {copy === 'copied' ? 'Copied' : 'Copy'}
        </button>
        <button type="button" onClick={() => setConfirming(true)} disabled={confirming} className={outlineButton}>
          New code
        </button>
      </div>
      <p role="status" className="text-xs text-muted">
        {copy === 'selected' && 'The code is selected: press ⌘C to copy it.'}
        {copy !== 'selected' && renewed && 'This is a new code. Paste it into PostShelf Bridge and press Pair.'}
      </p>
      {confirming && (
        <div className="flex flex-col gap-2 rounded-lg border border-warning/60 bg-warning/10 ps-3 pe-3 py-2.5 text-sm">
          <p>A new code disconnects PostShelf Bridge until you paste the new code into it. Make a new code?</p>
          <div className="flex gap-2">
            <button type="button" onClick={makeNewCode} disabled={regenerate.isPending} className={solidButton}>
              {regenerate.isPending ? 'Making a new code…' : 'Make a new code'}
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={regenerate.isPending} className={outlineButton}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** One status line: what it is about, and its words; a dot shows whether it is in order. */
function StatusLine({ label, ok, children }: { label: string; ok: boolean | null; children: ReactNode }) {
  const dot = ok === null ? 'bg-line' : ok ? 'bg-success' : 'bg-warning';
  return (
    <div className="flex items-baseline gap-3">
      <dt className="w-32 shrink-0 text-muted">{label}</dt>
      <dd className="flex min-w-0 items-baseline gap-2">
        <span aria-hidden className={`size-2 shrink-0 translate-y-[-1px] rounded-full ${dot}`} />
        <span dir="auto" className="wrap-anywhere">
          {children}
        </span>
      </dd>
    </div>
  );
}

/**
 * Connect Instagram: how to install and pair PostShelf Bridge, the pairing code and port it needs, and how the connection
 * stands now (the extension, its Instagram tab, the account this library is linked to). `bridge` is undefined until
 * the status has loaded. A page on plain http says where to pair it instead of showing the code (L6), and its steps
 * and status point at the computer for the code (L11).
 */
export function BridgeSection({ bridge }: { bridge: BridgeState | undefined }) {
  const secure = secureContext();
  const port = serverPort();
  const address = loopbackAddress();
  const bound = bridge?.boundAccount ?? null;
  const chrome = bridge?.igUserId ?? null;
  const otherAccount = bound !== null && chrome !== null && chrome !== bound;
  return (
    <section aria-labelledby="bridge-title" className="flex flex-col gap-3">
      <h2 id="bridge-title" className="text-lg font-semibold tracking-tight">
        Connect Instagram
      </h2>
      <p className="text-sm text-muted">
        The PostShelf Bridge extension lets the dashboard read your saved posts through your own logged-in Chrome. It is
        read-only, and your Instagram password and cookies never leave Chrome. Set it up once:
      </p>
      <ol className="flex list-decimal flex-col gap-1.5 ps-5 text-sm">
        <li>
          In Chrome, open <Code>chrome://extensions</Code> (type it in the address bar).
        </li>
        <li>
          Turn on <strong>Developer mode</strong>, at the top right.
        </li>
        <li>
          Choose <strong>Load unpacked</strong> and pick the <Code>extension</Code> folder inside the dashboard's project
          folder.
        </li>
        <li>
          Click the PostShelf Bridge button in Chrome's toolbar (pin it from the puzzle-piece menu first). Enter the port{' '}
          <Code>{port}</Code>, {secure ? PASTE.below : PASTE.onTheMac(address)}, and press <strong>Pair</strong>.
        </li>
      </ol>
      <div className={`${card} flex flex-col gap-4 ps-4 pe-4 py-4`}>
        {secure ? <PairingCode /> : <p className="text-sm">{pairOnTheMac(address)}</p>}
        <div className="flex items-baseline gap-3 text-sm">
          <span className="w-32 shrink-0 text-muted">Port</span>
          <span dir="ltr" className="font-mono">
            {port}
          </span>
        </div>
        <dl className="flex flex-col gap-1.5 border-t border-line pt-3 text-sm">
          <StatusLine label="Extension" ok={bridge === undefined ? null : bridge.connected}>
            {bridge === undefined ? 'Loading…' : bridgeLine(bridge, secure)}
          </StatusLine>
          <StatusLine label="Instagram tab" ok={bridge?.connected ? bridge.tabReady : null}>
            {bridge === undefined ? 'Loading…' : tabLine(bridge)}
          </StatusLine>
          <StatusLine label="Linked account" ok={bound === null ? null : !otherAccount}>
            {bridge === undefined ? 'Loading…' : accountLine(bridge)}
          </StatusLine>
        </dl>
      </div>
    </section>
  );
}
