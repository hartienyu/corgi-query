// Bounds apply while reading, including chunked responses without Content-Length.
export async function boundedJson(response, maximumBytes = 262144) {
  if (!/application\/json/i.test(response.headers.get('content-type') || '')) throw new Error('oem_response_invalid');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('oem_response_invalid');
  const chunks = []; let length = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maximumBytes) { await reader.cancel(); throw new Error('oem_response_too_large'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function isoDate(value) {
  const candidate = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})(?:T| |$)/.exec(value)?.[1];
  if (!candidate) return null;
  const date = new Date(candidate + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === candidate ? candidate : null;
}

export function publicText(value, serial, maximum = 180) {
  const result = typeof value === 'string' ? value.trim() : '';
  return result && result.length <= maximum && !result.toUpperCase().includes(serial) && !/[\u0000-\u001F\u007F]/.test(result) ? result : null;
}

export function requestSignal(signal, timeoutMs = 10000) {
  const deadline = AbortSignal.timeout(Math.max(1, Math.min(timeoutMs,11000)));
  return {deadline, signal: signal ? AbortSignal.any([signal, deadline]) : deadline};
}

export function responseFailure(response) {
  return [401,403].includes(response.status) ? 'oem_access_required' : response.status === 429 ? 'oem_rate_limited' : 'oem_http_error';
}
