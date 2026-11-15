import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { attachCleanupNotice, combineCleaned } from './notice.js';
import { getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { AzureHistoryCompatibilityError, sanitizeResponsesRequest } from './compat.js';

export const MAX_BODY_BYTES = 64 * 1024 * 1024;

// Undici accepts alternating arrays, pair iterables/Headers and header records.
export function headerPairs(headers) {
  if (Array.isArray(headers) && !Array.isArray(headers[0])) {
    const result = [];
    for (let i = 0; i < headers.length; i += 2) result.push([headers[i], headers[i + 1]]);
    return result;
  }
  return headers?.[Symbol.iterator] ? [...headers] : Object.entries(headers ?? {});
}

function headerValue(headers, key) {
  const pair = headerPairs(headers).find(([name]) => String(name).toLowerCase() === key);
  return pair === undefined ? undefined : String(pair[1]);
}

/** Preserve auth, attribution, UA, duplicates and spelling; length is body-owned. */
export function withoutContentLength(headers) {
  const result = [];
  for (const [name, value] of headerPairs(headers)) {
    if (String(name).toLowerCase() === 'content-length' || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) result.push(name, item);
  }
  return result;
}

export function matchesResponsesRequest(options, target) {
  if (!target || options.method !== 'POST' || typeof options.path !== 'string') return false;
  try {
    if (new URL(options.origin).origin !== target.origin) return false;
  } catch { return false; }
  const path = options.path.split('?')[0];
  const prefix = target.pathname.replace(/\/+$/, '');
  if (path !== prefix && !path.startsWith(`${prefix}/`)) return false;
  // Do not intercept model discovery, tools, Chat Completions, compaction or WS.
  return /\/responses\/?$/.test(path)
    && /^application\/(?:[a-z0-9.-]+\+)?json(?:\s*;|$)/i.test(headerValue(options.headers, 'content-type') ?? '');
}

function bytes(value) {
  if (typeof value === 'string') return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  return undefined;
}

function checkSize(length) {
  if (length > MAX_BODY_BYTES) {
    throw new AzureHistoryCompatibilityError('AZURE_COMPAT_BODY_TOO_LARGE',
      'Azure history compatibility supports JSON request bodies up to 64 MiB. Reduce attachments/history or disable compatibility for this provider.');
  }
}

function rewriteBytes(buffer, onCleaned) {
  checkSize(buffer.byteLength);
  let value;
  try { value = JSON.parse(buffer.toString('utf8')); }
  catch { return buffer; } // Invalid/non-JSON bodies are not repaired or reserialized.
  const sanitized = sanitizeResponsesRequest(value, onCleaned);
  return sanitized === value ? buffer : Buffer.from(JSON.stringify(sanitized));
}

export function rewriteDispatchOptions(options, onError = () => {}, onCleaned = () => {}) {
  const encoding = headerValue(options.headers, 'content-encoding');
  if (encoding && encoding.toLowerCase() !== 'identity') {
    throw new AzureHistoryCompatibilityError('AZURE_COMPAT_BODY_ENCODING',
      'Azure history compatibility requires an uncompressed JSON request body. Disable compatibility for this custom transport.');
  }
  const buffer = bytes(options.body);
  if (buffer !== undefined) {
    const cleaned = rewriteBytes(buffer, onCleaned);
    if (cleaned === buffer) return options;
    return { ...options, body: cleaned, headers: withoutContentLength(options.headers) };
  }
  const source = options.body instanceof Blob ? options.body.stream() : options.body;
  if (!source?.[Symbol.asyncIterator] && !source?.[Symbol.iterator]) {
    throw new AzureHistoryCompatibilityError('AZURE_COMPAT_BODY_TYPE',
      'Azure history compatibility cannot read this custom request body. Disable compatibility for this transport.');
  }
  // Node fetch can hand the dispatcher an async body, even for JSON strings.
  // Buffer only this opted-in request. Removing Content-Length lets Undici frame
  // the rewritten stream, without changing shared pools/proxies or global fetch.
  return {
    ...options,
    headers: withoutContentLength(options.headers),
    body: (async function* () {
      try {
        const chunks = [];
        let size = 0;
        for await (const chunk of source) {
          const part = bytes(chunk);
          if (part === undefined) {
            throw new AzureHistoryCompatibilityError('AZURE_COMPAT_BODY_TYPE',
              'Azure history compatibility requires a byte or text request stream.');
          }
          size += part.byteLength;
          checkSize(size);
          chunks.push(Buffer.from(part)); // The producer may reuse/mutate its chunk buffer.
        }
        yield rewriteBytes(Buffer.concat(chunks, size), onCleaned);
      } catch (error) { onError(error); throw error; }
    })(),
  };
}

export function createTransport(readConfig) {
  const scope = new AsyncLocalStorage();
  let active = false;
  let installed = false;
  return {
    install() {
      if (installed) throw new Error('Azure history transport is already installed.');
      const previous = getGlobalDispatcher();
      if (typeof previous.compose !== 'function') {
        throw new Error('Azure history compatibility requires an Undici dispatcher with compose().');
      }
      const dispatcher = previous.compose(dispatch => (options, handler) => {
        const call = scope.getStore();
        if (!active || !call?.enabled || !matchesResponsesRequest(options, call.target)) return dispatch(options, handler);
        call.compatibilityError = undefined;
        const recordError = error => {
          if (error instanceof AzureHistoryCompatibilityError) call.compatibilityError = error;
        };
        const recordCleaned = summary => {
          call.cleaned = combineCleaned(call.cleaned, summary);
        };
        try { return dispatch(rewriteDispatchOptions(options, recordError, recordCleaned), handler); }
        catch (error) { recordError(error); throw error; }
      });
      setGlobalDispatcher(dispatcher);
      active = installed = true;
      return () => {
        active = false;
        scope.disable();
        // A later plugin may wrap us (for example Codex UA). Do not overwrite it
        // or close a dispatcher whose pools belong to the host/another plugin.
        if (getGlobalDispatcher() === dispatcher) setGlobalDispatcher(previous);
      };
    },
    prepare(request) {
      const call = scope.getStore();
      if (call?.enabled && call.provider === request.provider) {
        try { call.target = new URL(request.baseURL); }
        catch { throw new Error('Azure history compatibility received an invalid provider endpoint.'); }
      }
    },
    stream(options, next) {
      const enabled = readConfig().providers?.[options.provider] === true;
      const provider = options.provider;
      // Generator construction does no I/O. Bind all iterator operations so
      // concurrency, return/throw and disabled nested requests stay isolated.
      return {
        [Symbol.asyncIterator]() {
          const call = { provider, enabled, requestId: randomUUID(), cleaned: undefined };
          const iterator = scope.run(call, () => next()[Symbol.asyncIterator]());
          const invoke = (method, value) => scope.run(call, async () => {
            try {
              const result = await (iterator[method]?.(value) ?? (method === 'throw'
                ? Promise.reject(value) : Promise.resolve({ done: true, value })));
              const local = call.compatibilityError;
              if (local && !options.signal?.aborted && !result.done
                && result.value?.type === 'finish' && result.value.reason?.kind === 'error') {
                call.compatibilityError = undefined;
                // SDKs flatten dispatcher failures to "Connection error.".
                // Restore only our request-local, static failure facts so the
                // normal DSH retry policy does not treat this as TRANSPORT.
                return { ...result, value: { ...result.value, reason: { kind: 'error', failure: local.failure } } };
              }
              if (!result.done && result.value?.type === 'finish') {
                const nextChunk = attachCleanupNotice(result.value, call.requestId, call.cleaned);
                call.cleaned = undefined;
                if (nextChunk !== result.value) return { ...result, value: nextChunk };
              }
              return result;
            } catch (error) {
              if (call.compatibilityError && !options.signal?.aborted && method !== 'throw') throw call.compatibilityError;
              throw error;
            }
          });
          return {
            [Symbol.asyncIterator]() { return this; },
            next(value) { return invoke('next', value); },
            return(value) { return invoke('return', value); },
            throw(error) { return invoke('throw', error); },
          };
        },
      };
    },
  };
}
