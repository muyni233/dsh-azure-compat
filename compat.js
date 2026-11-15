/** Request-local OpenAI Responses history normalization, never a session-log edit. */
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const REPLAYABLE_TYPES = new Set(['message', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output']);
const MESSAGE_TYPES = new Set(['message', 'agent_message']);
const TOOL_OUTPUT_TYPES = new Set(['function_call_output', 'custom_tool_call_output']);

function hasInlinePayload(item, message) {
  if (message) return typeof item.content === 'string' || (Array.isArray(item.content) && item.content.length > 0);
  if (TOOL_OUTPUT_TYPES.has(item.type)) return typeof item.output === 'string' || Array.isArray(item.output);
  if (item.type === 'function_call') return typeof item.name === 'string' && typeof item.arguments === 'string';
  if (item.type === 'custom_tool_call') return typeof item.name === 'string' && typeof item.input === 'string';
  return false;
}

function hasNonEmptyPayload(value) {
  const visible = item => typeof item === 'string' && item.trim().length > 0;
  if (typeof value === 'string') return visible(value);
  if (!Array.isArray(value)) return false;
  return value.some(part => record(part) && (
    visible(part.text)
    || (part.type === 'input_image' && (visible(part.image_url) || visible(part.file_id)))
    || (part.type === 'input_file' && (visible(part.file_data) || visible(part.file_id) || visible(part.file_url)))
  ));
}

function hasNonEmptyInlinePayload(item, message) {
  if (message) return hasNonEmptyPayload(item.content);
  if (TOOL_OUTPUT_TYPES.has(item.type)) return hasNonEmptyPayload(item.output);
  if (item.type === 'function_call') return hasNonEmptyPayload(item.arguments);
  if (item.type === 'custom_tool_call') return hasNonEmptyPayload(item.input);
  return false;
}

function hasEncryptedProtocolPart(item) {
  const parts = MESSAGE_TYPES.has(item.type) || (item.type === undefined && typeof item.role === 'string')
    ? item.content : TOOL_OUTPUT_TYPES.has(item.type) ? item.output : undefined;
  return Array.isArray(parts) && parts.some(part => record(part) && part.type === 'encrypted_content');
}

export class AzureHistoryCompatibilityError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AzureHistoryCompatibilityError';
    this.code = code;
    // DSH 0.2.2-rc.3 normalizes cross-package errors through matching own
    // code/failure data (dsh-llm/src/adapter-failure.ts), not arbitrary SDK codes.
    this.failure = Object.freeze({ code, message });
  }
}

/**
 * Only protocol-owned fields at the root/input-item boundary are edited.
 * arguments, output, metadata, text, images, schemas and nested business JSON
 * are opaque; recursively removing every key named `id` would corrupt them.
 *
 * There is no proof that a remote-only reference has a complete local copy.
 * Fail before sending rather than silently deleting the user's sole context.
 */
export function sanitizeResponsesRequest(body, onHistoryCleaned = () => {}) {
  if (!record(body) || (!Array.isArray(body.input) && typeof body.input !== 'string')) return body;
  if (body.previous_response_id !== undefined && body.previous_response_id !== null && body.previous_response_id !== '') {
    throw new AzureHistoryCompatibilityError('AZURE_COMPAT_REMOTE_HISTORY',
      'Azure history compatibility cannot safely replay previous_response_id. Resend the complete local conversation or disable compatibility for this provider.');
  }
  if (body.conversation !== undefined && body.conversation !== null) {
    throw new AzureHistoryCompatibilityError('AZURE_COMPAT_REMOTE_HISTORY',
      'Azure history compatibility cannot transfer a server-side conversation. Resend the complete local conversation or disable compatibility for this provider.');
  }

  let changed = false;
  const summary = { reasoningItems: 0, resourceIds: 0, encryptedFields: 0 };
  let input = body.input;
  if (Array.isArray(input)) {
    const cleaned = [];
    for (const item of input) {
      if (!record(item)) { cleaned.push(item); continue; }
      if (item.type === 'item_reference') {
        throw new AzureHistoryCompatibilityError('AZURE_COMPAT_REMOTE_HISTORY',
          'Azure history compatibility cannot safely expand item_reference. Resend the complete local conversation or disable compatibility for this provider.');
      }
      if (item.type === 'reasoning') {
        // A reasoning item without its encrypted payload can be invalid too.
        // Dropping this transport-only replay item does not disable new reasoning.
        summary.reasoningItems += 1;
        if (own(item, 'id')) summary.resourceIds += 1;
        if (own(item, 'encrypted_content')) summary.encryptedFields += 1;
        changed = true;
        continue;
      }
      if (hasEncryptedProtocolPart(item)) {
        throw new AzureHistoryCompatibilityError('AZURE_COMPAT_OPAQUE_HISTORY',
          'Azure history compatibility cannot recover encrypted task/tool content. Keep the original resource or resend the complete task in plaintext.');
      }
      const message = item.type === 'message' || (item.type === undefined && typeof item.role === 'string');
      const replayable = message || REPLAYABLE_TYPES.has(item.type);
      if (!replayable) {
        if (own(item, 'encrypted_content') || item.type === 'compaction' || item.type === 'context_compaction') {
          throw new AzureHistoryCompatibilityError('AZURE_COMPAT_OPAQUE_HISTORY',
            'Azure history compatibility cannot safely discard an opaque or compacted history item. Use a conversation with complete text/tool history or disable compatibility.');
        }
        cleaned.push(item);
        continue;
      }
      if (own(item, 'id') || own(item, 'encrypted_content')) {
        if (!hasInlinePayload(item, message)) {
          throw new AzureHistoryCompatibilityError('AZURE_COMPAT_REMOTE_HISTORY',
            'Azure history compatibility cannot remove the only payload of a history item. Resend complete text/tool history or disable compatibility.');
        }
        const encrypted = item.encrypted_content;
        if (encrypted !== undefined && encrypted !== null && encrypted !== '' && !hasNonEmptyInlinePayload(item, message)) {
          throw new AzureHistoryCompatibilityError('AZURE_COMPAT_OPAQUE_HISTORY',
            'Azure history compatibility cannot replace an encrypted-only history item with an empty payload. Resend the complete text/tool result or disable compatibility.');
        }
        if (own(item, 'id')) summary.resourceIds += 1;
        if (own(item, 'encrypted_content')) summary.encryptedFields += 1;
        const copy = { ...item };
        delete copy.id;
        delete copy.encrypted_content;
        cleaned.push(copy);
        changed = true;
      } else cleaned.push(item);
    }
    const onlyTrailers = cleaned.every(item => record(item) && ['compaction_trigger', 'additional_tools'].includes(item.type));
    if (changed && (cleaned.length === 0 || onlyTrailers) && input.length > 0) {
      throw new AzureHistoryCompatibilityError('AZURE_COMPAT_EMPTY_HISTORY',
        'Azure history compatibility would remove the entire request input. Provide complete text/tool history or disable compatibility.');
    }
    if (changed) input = cleaned;
  }

  let include = body.include;
  if (Array.isArray(include)) {
    const filtered = include.filter(value => value !== 'reasoning.encrypted_content');
    if (filtered.length !== include.length) { include = filtered; changed = true; }
  }
  if (!changed) return body;
  const result = { ...body, input };
  if (include !== body.include) {
    if (include.length) result.include = include;
    else delete result.include;
  }
  if (summary.reasoningItems + summary.resourceIds + summary.encryptedFields > 0) onHistoryCleaned(Object.freeze(summary));
  return result;
}
