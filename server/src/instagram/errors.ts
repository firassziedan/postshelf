/** Why the pacer did not run a request now. Each has a sentence for the user; `budget` and `rate_limited` say until when. */
export type IgUnavailableReason = 'not_connected' | 'idle' | 'budget' | 'paused' | 'rate_limited' | 'cancelled';

const UNAVAILABLE_WORDS: Readonly<Record<IgUnavailableReason, string>> = {
  not_connected: 'PostShelf Bridge is not connected. Open Chrome with the extension, then try again.',
  idle: 'Instagram is only asked while you are using the viewer.',
  budget: "Today's Instagram budget is used up.",
  paused: 'Instagram is paused.',
  rate_limited: 'Instagram asked to slow down. Try again in a few minutes.',
  cancelled: 'The Instagram request was cancelled.',
};

/**
 * The request was not answered and nothing about it went wrong on Instagram's side: the bridge is away, the lane is
 * closed or out of budget, requests are paused or held after a 429, or the caller cancelled. `retryAt` (epoch ms) says
 * when it is worth asking again, or is null when that depends on the user.
 */
export class IgUnavailableError extends Error {
  readonly reason: IgUnavailableReason;
  readonly retryAt: number | null;

  constructor(reason: IgUnavailableReason, retryAt: number | null = null) {
    super(UNAVAILABLE_WORDS[reason]);
    this.name = 'IgUnavailableError';
    this.reason = reason;
    this.retryAt = retryAt;
  }
}

/** Instagram (or the bridge) stopped all requests until the user resumes. `reason` is the banner's sentence. */
export class IgHardStopError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = 'IgHardStopError';
    this.reason = reason;
  }
}

/** Instagram did not answer properly and the request is out of retries. `reason` is the raw token (e.g. `http_500`). */
export class IgRequestError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super('Instagram did not answer the request. Try again in a minute.');
    this.name = 'IgRequestError';
    this.reason = reason;
  }
}

/**
 * The bridge could not run a job. `not_connected` and `no_tab` mean the request was certainly not sent, so the pacer
 * neither logs nor counts it. `timeout` means it may have reached Instagram, and it is counted (ruling P30).
 */
export class BridgeUnavailableError extends Error {
  readonly reason: 'not_connected' | 'no_tab' | 'timeout';

  constructor(reason: 'not_connected' | 'no_tab' | 'timeout', message?: string) {
    super(message ?? `PostShelf Bridge could not run the request (${reason}).`);
    this.name = 'BridgeUnavailableError';
    this.reason = reason;
  }
}
