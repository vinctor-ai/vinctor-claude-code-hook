/**
 * The one cross-adapter rule for accepting a service-supplied audit event id: a
 * string carrying at least one ASCII alphanumeric. A blank, whitespace-only or
 * punctuation-only id is no evidence that anything was recorded, so it counts
 * as missing (PKA-129).
 *
 * Where a rejected id actually BLOCKS is the enforce path: a permit whose audit
 * id fails this test becomes a fail-closed deny. On the best-effort audit paths
 * (`/v1/observe`, and `/v1/simulate` where the adapter has it) the resulting
 * ServiceUnavailableError is logged to stderr and the tool call proceeds — by
 * design, because those paths exist not to block. There the rule surfaces an
 * audit gap rather than enforcing one.
 */
export function hasUsableAuditEventId(value: unknown): value is string {
  return typeof value === "string" && /[A-Za-z0-9]/.test(value);
}
