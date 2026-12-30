/**
 * R40 P-28 — first-party failure counts, client side.
 *
 * When an export, a save or a caption job finally fails (after its
 * own retries settle — never on every attempt), the app tells the
 * server "one more of those failed today". The request carries the
 * kind and — when the caller supplies it (R50: export failures do) —
 * the RAW underlying error's name + message, so the next real failure
 * leaves server-side evidence instead of just a number. That cause is
 * an error string from the failing library/browser, never project
 * content: no words, no clips, nothing from inside a project. The
 * server logs the cause and still stores counts only.
 *
 * Fire-and-forget by design: the call is silent on failure, is never
 * awaited by the user's flow, and can never block or error it. If the
 * server cannot store the count yet, the user's work is unaffected.
 */

import type { HealthCountsSummary } from './healthEvents';

export type FailureKind = 'export' | 'save' | 'transcribe';

export const FAILURE_KINDS: readonly FailureKind[] = ['export', 'save', 'transcribe'];

export function isFailureKind(value: unknown): value is FailureKind {
  return value === 'export' || value === 'save' || value === 'transcribe';
}

type Fetcher = (url: string, init: Record<string, unknown>) => Promise<unknown>;

/** The raw-cause shape carried alongside a failure count (R50). */
export interface FailureCause {
  name: string;
  message: string;
}

const MAX_CAUSE_NAME_CHARS = 100;
const MAX_CAUSE_MESSAGE_CHARS = 500;

/**
 * Normalizes any thrown value into the { name, message } pair the
 * telemetry payload carries — the RAW error, not the humanized
 * user-facing string (ExportPanel maps what the user sees separately
 * via exportErrors.ts; this is the diagnosis channel). Bounded so a
 * pathological library message can't bloat the request. Returns
 * undefined when there is no cause to report.
 */
export function describeFailureCause(cause: unknown): FailureCause | undefined {
  if (cause === null || cause === undefined) return undefined;
  if (cause instanceof Error) {
    return {
      name: (cause.name || 'Error').slice(0, MAX_CAUSE_NAME_CHARS),
      message: cause.message.slice(0, MAX_CAUSE_MESSAGE_CHARS),
    };
  }
  if (typeof cause === 'string') {
    return { name: 'Error', message: cause.slice(0, MAX_CAUSE_MESSAGE_CHARS) };
  }
  if (typeof cause === 'object') {
    const obj = cause as { name?: unknown; message?: unknown };
    const name = typeof obj.name === 'string' && obj.name ? obj.name : 'Error';
    const message = typeof obj.message === 'string' ? obj.message : String(cause);
    return { name: name.slice(0, MAX_CAUSE_NAME_CHARS), message: message.slice(0, MAX_CAUSE_MESSAGE_CHARS) };
  }
  return { name: 'Error', message: String(cause).slice(0, MAX_CAUSE_MESSAGE_CHARS) };
}

/**
 * Record one final failure. Never throws, never returns a promise the
 * caller needs — safe to call inline at any failure site. `cause`,
 * when supplied, rides along as { name, message } (see
 * describeFailureCause); when omitted the body is exactly { kind },
 * as before.
 */
export function recordFailure(
  kind: FailureKind,
  idToken: string | null | undefined,
  fetcher?: Fetcher,
  cause?: unknown,
): void {
  if (!idToken || !isFailureKind(kind)) return;
  const send: Fetcher = fetcher ?? ((url, init) => fetch(url, init as RequestInit));
  const described = describeFailureCause(cause);
  try {
    void Promise.resolve(
      send('/api/failure-count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify(described ? { kind, cause: described } : { kind }),
      }),
    ).catch(() => undefined);
  } catch {
    // Counting must never disturb the flow that failed.
  }
}

/** The admin readout shape the endpoint returns (see api/_lib.ts). */
export interface FailureDayCounts {
  day: string;
  export: number;
  save: number;
  transcribe: number;
  total: number;
}

export interface FailureCountsSummary {
  today: FailureDayCounts;
  last7Days: { export: number; save: number; transcribe: number; total: number };
  days: FailureDayCounts[];
  /** R41 WS-D — aggregate health buckets (last 14 days), when the endpoint provides them. */
  health?: HealthCountsSummary;
}

/** Plain labels for the admin "What's failing" section. */
export const FAILURE_KIND_LABELS: Record<FailureKind, string> = {
  export: 'Exports',
  save: 'Saves',
  transcribe: 'Caption jobs',
};
