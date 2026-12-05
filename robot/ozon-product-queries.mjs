import { constants, createCipheriv, createPublicKey, publicEncrypt, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const { OZON_CLIENT, OZON_TOKEN, QUERY_SKU, QUERY_FROM, QUERY_TO, MARKET_TEXT, RESULT_RECIPIENT } = process.env;
const dateFormat = /^\d{4}-\d{2}-\d{2}$/;
const sku = Number(QUERY_SKU);

if (!OZON_CLIENT || !OZON_TOKEN || !RESULT_RECIPIENT) {
  throw new Error('Ozon access or encryption recipient is missing');
}
if (!Number.isSafeInteger(sku) || sku < 1 || !dateFormat.test(QUERY_FROM) || !dateFormat.test(QUERY_TO) || QUERY_FROM > QUERY_TO) {
  throw new Error('Invalid SKU or query dates');
}

const publicRecipient = createPublicKey({
  key: Buffer.from(RESULT_RECIPIENT, 'base64'),
  format: 'der',
  type: 'spki'
});
if (publicRecipient.asymmetricKeyType !== 'rsa' || publicRecipient.asymmetricKeyDetails.modulusLength < 3072) {
  throw new Error('Invalid encryption recipient');
}

async function readReport(endpoint, request, label) {
  try {
    const response = await fetch('https://api-seller.ozon.ru' + endpoint, {
      method: 'POST',
      headers: { 'Client-Id': OZON_CLIENT, 'Api-Key': OZON_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(20000)
    });
    return { label, status: response.status, data: await response.text() };
  } catch (error) {
    return { label, status: null, error: error.name };
  }
}

const reports = [];
for (const sort of ['BY_SEARCHES', 'BY_GMV']) {
  reports.push(await readReport('/v1/analytics/product-queries/details', {
    skus: [sku], date_from: QUERY_FROM + 'T00:00:00Z', date_to: QUERY_TO + 'T23:59:59Z',
    limit_by_sku: 15, page: 0, page_size: 100,
    sort_by: sort, sort_dir: 'DESCENDING'
  }, sort));
}

if (MARKET_TEXT?.trim()) {
  reports.push(await readReport('/v1/search-queries/text', {
    text: MARKET_TEXT.trim(), limit: '30', offset: '0',
    sort_by: 'CLIENT_COUNT', sort_dir: 'DESC'
  }, 'MARKET_TEXT'));
}

const sessionKey = randomBytes(32);
const iv = randomBytes(12);
const cipher = createCipheriv('aes-256-gcm', sessionKey, iv);
const encrypted = Buffer.concat([cipher.update(JSON.stringify(reports)), cipher.final()]);
const wrapping = publicEncrypt(
  { key: publicRecipient, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
  sessionKey
);
const payload = Object.fromEntries(
  Object.entries({ wrapping, iv, tag: cipher.getAuthTag(), encrypted }).map(([field, value]) => [field, value.toString('base64')])
);
writeFileSync('ozon-query-result.json', JSON.stringify(payload), { flag: 'wx' });
