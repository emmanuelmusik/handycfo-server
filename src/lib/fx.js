// Exchange rates from the European Central Bank, through the free Frankfurter API (no key).
// A rate is "how many units of the business currency one unit of the other currency is worth".
const BASE_URL = 'https://api.frankfurter.dev/v1';
const CURRENCIES = ['EUR', 'USD', 'GBP'];
const cache = new Map(); // key -> { value, at }
const TTL_MS = 6 * 60 * 60 * 1000;

const round6 = (n) => Math.round(n * 1e6) / 1e6;

async function getJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`rate service answered ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// Rate for one date (weekends and holidays use the last published day). Returns { rate, rateDate }.
export async function getRate(from, to, date) {
  const f = String(from || '').toUpperCase();
  const t = String(to || '').toUpperCase();
  if (!CURRENCIES.includes(f) || !CURRENCIES.includes(t)) throw new Error('Unknown currency');
  if (f === t) return { rate: 1, rateDate: date || null };
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) && date <= new Date().toISOString().slice(0, 10) ? date : 'latest';
  const key = `${f}>${t}@${day}`;
  const hit = cache.get(key);
  if (hit && (day !== 'latest' || Date.now() - hit.at < TTL_MS)) return hit.value;
  const data = await getJson(`${BASE_URL}/${day}?base=${f}&symbols=${t}`);
  const rate = Number(data?.rates?.[t]);
  if (!(rate > 0)) throw new Error('No rate for that date');
  const value = { rate: round6(rate), rateDate: data.date || null };
  cache.set(key, { value, at: Date.now() });
  return value;
}

// Today's rates into `to`: { USD: 0.95, GBP: 1.17, EUR: 1 }.
export async function getLatestInto(to) {
  const t = String(to || '').toUpperCase();
  if (!CURRENCIES.includes(t)) throw new Error('Unknown currency');
  const key = `latest-into-${t}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const others = CURRENCIES.filter((c) => c !== t);
  const data = await getJson(`${BASE_URL}/latest?base=${t}&symbols=${others.join(',')}`);
  const out = { [t]: 1 };
  for (const c of others) {
    const r = Number(data?.rates?.[c]);
    if (r > 0) out[c] = round6(1 / r);
  }
  cache.set(key, { value: out, at: Date.now() });
  return out;
}

export const toBase = (amount, rate) => Math.round(Number(amount) * Number(rate) * 100) / 100;

// Fields to store on an entry: { exchange_rate, amount_base }. Throws if the rate cannot be fetched.
export async function conversionFor(amount, currency, baseCurrency, date) {
  if (!currency || currency === baseCurrency) return { exchange_rate: 1, amount_base: Math.round(Number(amount) * 100) / 100 };
  const { rate } = await getRate(currency, baseCurrency, date);
  return { exchange_rate: rate, amount_base: toBase(amount, rate) };
}
