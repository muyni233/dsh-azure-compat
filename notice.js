/** Model-hidden, content-free receipt carried by the existing finish record. */
export const NOTICE_KEY = 'dsh.azure-history-compat';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0;

export function validCounts(value) {
  return record(value) && ['reasoningItems', 'resourceIds', 'encryptedFields'].every(key => count(value[key]))
    && value.reasoningItems + value.resourceIds + value.encryptedFields > 0;
}

export function combineCleaned(previous, next) {
  if (!validCounts(next)) return previous;
  const base = previous ?? { requests: 0, reasoningItems: 0, resourceIds: 0, encryptedFields: 0 };
  return {
    requests: base.requests + 1,
    reasoningItems: base.reasoningItems + next.reasoningItems,
    resourceIds: base.resourceIds + next.resourceIds,
    encryptedFields: base.encryptedFields + next.encryptedFields,
  };
}

/** Preserve native replay exactly; never fabricate native state for a success. */
export function attachCleanupNotice(chunk, requestId, cleaned) {
  if (chunk?.type !== 'finish' || !validCounts(cleaned) || !Number.isSafeInteger(cleaned.requests) || cleaned.requests < 1) return chunk;
  const original = chunk.replayState;
  const failed = chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted';
  if ((!record(original) || !record(original.response)) && !failed) return chunk;
  const receipt = {
    version: 1,
    requestId,
    requests: cleaned.requests,
    reasoningItems: cleaned.reasoningItems,
    resourceIds: cleaned.resourceIds,
    encryptedFields: cleaned.encryptedFields,
  };
  // Error/aborted finishes normally persist in assistant/attempt.stream. A
  // cancellation racing after that finish can retain it with interrupted text;
  // the intentionally non-pi-ai envelope then degrades to neutral replay.
  // It is a receipt, never native replay state or model-visible content.
  return { ...chunk, replayState: { ...(record(original) ? original : {}), response: {
    ...(record(original?.response) ? original.response : {}), [NOTICE_KEY]: receipt,
  } } };
}
