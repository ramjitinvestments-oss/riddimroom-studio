import {
  verifyRequest,
  recordFailureCount,
  recordHealthEvent,
  validateHealthEvent,
  isFailureKind,
  type ApiRequest,
  type ApiResponse,
} from './_lib.js';

// R40 P-28: POST /api/failure-count — record ONE final failure count
// ({ kind: 'export' | 'save' | 'transcribe' }). Counts only: the body
// carries nothing else and nothing else is stored. Authenticated like
// every /api route (the caller's own token is the Firestore
// credential, per api/_lib.ts).
//
// R41 WS-D: the same endpoint also accepts ONE aggregate health event
// ({ health: { type, buckets } }) — camera-take buckets, export/save
// successes, session longtask buckets, door opens — validated against
// the strict allowlists in _lib.ts and stored as namespaced counters
// in the same per-day document. The { kind } failure path above is
// unchanged. No new function file: api/ stays within its pinned count.
//
// Silent-degrade by design: when Firestore refuses the write (the
// published rules have no failureCounts branch yet — see the P-28
// note in _lib.ts), the answer is still a calm 202 with
// recorded:false. The client is fire-and-forget and never shows this
// endpoint's result to the user either way.
//
// R50: a { kind } body may ALSO carry `cause: { name, message }` — the
// raw underlying error from the client (see src/lib/failureCounts.ts).
// It is sanitized (strings only, length-bounded) and written to the
// server log ONLY: it is evidence for diagnosing the next real
// failure, never stored in Firestore, and the stored counts and the
// response contract (200/202 { success, recorded }) are unchanged.

/** Sanitizes an untrusted `cause` payload into bounded strings, or null when unusable. */
export function sanitizeFailureCause(raw: unknown): { name: string; message: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { name?: unknown; message?: unknown };
  if (typeof obj.message !== 'string' || obj.message.length === 0) return null;
  const name = typeof obj.name === 'string' && obj.name.length > 0 ? obj.name : 'Error';
  return { name: name.slice(0, 100), message: obj.message.slice(0, 500) };
}
export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method not allowed.' });
    return;
  }
  const decoded = await verifyRequest(req, res);
  if (!decoded) return;

  const body = req.body as { kind?: unknown; health?: unknown; cause?: unknown } | null | undefined;

  // R41 health-event shape (present only when the caller sent one).
  if (body && typeof body === 'object' && 'health' in body) {
    const event = validateHealthEvent(body.health);
    if (!event) {
      res.status(400).json({ success: false, error: 'Unknown health event.' });
      return;
    }
    try {
      await recordHealthEvent(event, decoded.idToken);
      res.status(200).json({ success: true, recorded: true });
    } catch (err: any) {
      console.warn('[failure-count] health event not recorded:', err?.message || err);
      res.status(202).json({ success: true, recorded: false });
    }
    return;
  }

  const kind = body?.kind;
  if (!isFailureKind(kind)) {
    res.status(400).json({ success: false, error: 'Unknown failure kind.' });
    return;
  }

  // R50: server-side evidence of the raw cause (function log only —
  // the Firestore write below remains counts-only, unchanged).
  const cause = sanitizeFailureCause(body?.cause);
  if (cause) {
    console.warn(`[failure-count] ${kind} failure cause: ${cause.name}: ${cause.message}`);
  }

  try {
    await recordFailureCount(kind, decoded.idToken);
    res.status(200).json({ success: true, recorded: true });
  } catch (err: any) {
    console.warn('[failure-count] not recorded:', err?.message || err);
    res.status(202).json({ success: true, recorded: false });
  }
}
