// ASUS EU RMA public warranty inquiry adapter (HTML form + CSRF token, no captcha).
// Note: Some cloud datacenter IPs may receive HTTP 429 from CloudFront; in that case
// the adapter cleanly reports oem_rate_limited so the UI falls back to the official page.
// No credentials, captcha bypass, retries, serial caches, or raw-response logging.
import { isoDate, publicText, requestSignal, responseFailure } from './http.mjs';

const ORIGIN = 'https://eu-rma.asus.com';
const FORM_PATH = '/uk/info/warranty';
const POST_PATH = '/uk/info/warrantyCheck';
const CN_WARRANTY_PAGE = 'https://www.asus.com.cn/support/warranty-status-inquiry/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function boundedText(response, maximumBytes = 262144) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('oem_response_invalid');
  const chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maximumBytes) {
      await reader.cancel();
      throw new Error('oem_response_too_large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

function collectCookies(response) {
  const list = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : []);
  return list
    .map(item => String(item || '').split(';')[0].trim())
    .filter(pair => pair.includes('='))
    .join('; ');
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .trim();
}

function parseField(html, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|[>\\s])${escaped}\\s*:\\s*([^<]{1,200})`, 'i').exec(html);
  return match ? decodeEntities(match.at(1)) : null;
}

function parseAsusDate(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const direct = isoDate(trimmed);
  if (direct) return direct;
  const slash = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(trimmed);
  if (slash) return isoDate(`${slash.at(1)}-${slash.at(2).padStart(2, '0')}-${slash.at(3).padStart(2, '0')}`);
  return null;
}

export function createAsusResolver({ fetchImpl = globalThis.fetch, timeoutMs = 10000, now = () => new Date() } = {}) {
  return async function identify({ serialNumber, brandId, signal } = {}) {
    if (brandId && brandId !== 'asus') return { status: 'not_configured', reasonCode: 'provider_brand_mismatch' };
    const serial = typeof serialNumber === 'string' ? serialNumber.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{12,17}$/.test(serial)) return { status: 'not_found', reasonCode: 'invalid_serial_format' };
    if (signal?.aborted) return { status: 'unavailable', reasonCode: 'lookup_aborted' };
    const request = requestSignal(signal, timeoutMs);
    try {
      const formUrl = new URL(FORM_PATH, ORIGIN);
      const getResp = await fetchImpl(formUrl, {
        signal: request.signal,
        redirect: 'error',
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-GB,en;q=0.9',
          'User-Agent': USER_AGENT,
        },
      });
      if (!getResp.ok) return { status: 'unavailable', reasonCode: responseFailure(getResp) };
      const formHtml = await boundedText(getResp);
      const tokenMatch = /name=["']_token["'][^>]*value=["']([^"']{10,200})["']/i.exec(formHtml)
        || /value=["']([^"']{10,200})["'][^>]*name=["']_token["']/i.exec(formHtml);
      if (!tokenMatch) return { status: 'unavailable', reasonCode: 'oem_response_invalid' };
      const cookieHeader = collectCookies(getResp);

      const postUrl = new URL(POST_PATH, ORIGIN);
      const postHeaders = {
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-GB,en;q=0.9',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
        Origin: ORIGIN,
        Referer: formUrl.href,
      };
      if (cookieHeader) postHeaders.Cookie = cookieHeader;

      const postResp = await fetchImpl(postUrl, {
        method: 'POST',
        signal: request.signal,
        redirect: 'follow',
        headers: postHeaders,
        body: new URLSearchParams({ _token: tokenMatch.at(1), serial_no: serial }),
      });
      if (!postResp.ok) return { status: 'unavailable', reasonCode: responseFailure(postResp) };
      const resultHtml = await boundedText(postResp);

      const modelRaw = parseField(resultHtml, 'Model');
      const countryRaw = parseField(resultHtml, 'Country');
      const startDate = parseAsusDate(parseField(resultHtml, 'Warranty start date'));
      const endDate = parseAsusDate(parseField(resultHtml, 'Warranty end date'));

      if (!modelRaw && !startDate && !endDate) {
        if (/wrong serial number|invalid serial|not found|does not exist/i.test(resultHtml)) {
          return { status: 'not_found', reasonCode: 'oem_not_found' };
        }
        if (/captcha|recaptcha|access denied|too many requests/i.test(resultHtml)) {
          return { status: 'unavailable', reasonCode: 'verification_required' };
        }
        return { status: 'not_found', reasonCode: 'oem_not_found' };
      }

      const modelCode = publicText(modelRaw, serial, 100);
      if (!modelCode) return { status: 'unavailable', reasonCode: 'oem_identity_incomplete' };
      const displayName = /^asus\b|^rog\b|^tuf\b/i.test(modelCode) ? modelCode : `ASUS ${modelCode}`;
      const country = publicText(countryRaw, serial, 60);
      const date = now();
      const checkedAt = date.toISOString();
      const today = new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const status = endDate ? (endDate >= today ? 'active' : 'expired') : 'unknown';
      const coverages = (startDate || endDate) ? [{
        name: 'ASUS Standard Warranty',
        type: 'base',
        status,
        startDate,
        endDate,
        description: country ? `Country/Region: ${country}` : null,
        parts: { startDate: null, endDate: null },
        labor: { startDate: null, endDate: null },
        onsite: { startDate: null, endDate: null },
      }] : [];

      return {
        device: {
          displayName,
          modelCode,
          lookupKeys: [modelCode],
          productUrl: CN_WARRANTY_PAGE,
        },
        warranty: {
          status,
          startDate,
          endDate,
          coverages,
          checkedAt,
          sourceUrl: formUrl.href,
        },
      };
    } catch (error) {
      return {
        status: 'unavailable',
        reasonCode: signal?.aborted ? 'lookup_aborted' : request.deadline.aborted ? 'oem_timeout' : error.message === 'oem_response_too_large' ? error.message : 'oem_unavailable',
      };
    }
  };
}

export const identify = createAsusResolver();
