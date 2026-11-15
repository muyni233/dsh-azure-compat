/** Pure Chat Definition; reused verbatim by the prebuilt Client artifact. */
export const NOTICE_KIND = 'azure-history-compat';
export const NOTICE_KEY = 'dsh.azure-history-compat';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;

function readReceipt(envelope) {
  const value = envelope?.response?.[NOTICE_KEY];
  if (!record(value) || value.version !== 1 || typeof value.requestId !== 'string'
    || !/^[a-f0-9-]{36}$/i.test(value.requestId) || !positive(value.requests)
    || !['reasoningItems', 'resourceIds', 'encryptedFields'].every(key => natural(value[key]))
    || value.reasoningItems + value.resourceIds + value.encryptedFields === 0) return undefined;
  // Never carry unknown fields (or accidental content) into the UI.
  return { requestId: value.requestId, requests: value.requests,
    reasoningItems: value.reasoningItems, resourceIds: value.resourceIds, encryptedFields: value.encryptedFields };
}

export function receiptFromEvent(event) {
  if (!['assistant/message', 'assistant/attempt'].includes(event?.type)
    || !natural(event.data?.turn) || !natural(event.data?.step) || !natural(event.seq)) return undefined;
  const records = event.data.stream;
  if (Array.isArray(records)) {
    for (let i = records.length - 1; i >= 0; i--) {
      const item = records[i];
      if (item?.type !== 'chunk' || item.chunk?.type !== 'finish') continue;
      const receipt = readReceipt(item.chunk.replayState);
      if (receipt) return receipt;
    }
  }
  return event.type === 'assistant/message' ? readReceipt(event.data.message?.source?.replayState) : undefined;
}

function addReceipt(state, event) {
  const receipt = receiptFromEvent(event);
  if (!receipt || state.seen.includes(receipt.requestId)) return state;
  return {
    ...state,
    seen: [...state.seen, receipt.requestId],
    requests: state.requests + receipt.requests,
    reasoningItems: state.reasoningItems + receipt.reasoningItems,
    resourceIds: state.resourceIds + receipt.resourceIds,
    encryptedFields: state.encryptedFields + receipt.encryptedFields,
  };
}

export const noticeDefinition = {
  kind: NOTICE_KIND,
  target: 'chat',
  match: event => receiptFromEvent(event) ? { id: String(event.data.turn), role: 'start' } : null,
  start: (_context, match) => addReceipt({ firstSeq: match.event.seq, seen: [], requests: 0, reasoningItems: 0, resourceIds: 0, encryptedFields: 0 }, match.event),
  update: (context, match) => addReceipt(context.state, match.event),
  buildViewNode(context) {
    const state = context.state;
    if (!state || state.requests === 0) return null;
    const location = context.start?.location ?? context.matches[0]?.location;
    if (location?.kind !== 'step' && location?.kind !== 'turn') return null;
    const turn = location.turn;
    const control = turn.data?.get('turn-process')?.controlAnchorSeq;
    // Native turn-process may fall back to turn/start before any output exists.
    // Do not anchor a notice ahead of the user's input. A real process anchor
    // keeps it before Assistant replies, preserving the native footer/branch.
    const processAnchor = Number.isFinite(control) && (turn.start === undefined || control > turn.start.seq)
      ? control : state.firstSeq;
    const anchorSeq = Math.min(state.firstSeq, processAnchor) - 0.01;
    const data = { requests: state.requests, reasoningItems: state.reasoningItems,
      resourceIds: state.resourceIds, encryptedFields: state.encryptedFields };
    return { key: context.key, kind: NOTICE_KIND, id: context.id, target: 'chat',
      anchorSeq, location: { kind: 'turn', turn }, visibility: 'visible', groupTree: 'turn', data };
  },
};
