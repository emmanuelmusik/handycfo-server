import { supabaseAdmin } from './supabaseAdmin.js';
import { conversionFor } from './fx.js';

// Repeating income and expenses. A template (recurring_items) says "every month on the 5th";
// this module creates the real entries when they become due. Running it twice is harmless:
// a unique index lets each template create each date only once.

const MAX_PER_RUN = 400;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const isIsoDate = (s) => DATE_RE.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
export const todayIso = () => new Date().toISOString().slice(0, 10);

const daysIn = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); // m is 0-based

// The date after `date`. Monthly and yearly keep the day of the first date where possible
// (the 31st becomes the 28th/30th in short months, then goes back to the 31st).
export function nextDate(date, frequency, anchorDay) {
  const [y, m, d] = date.split('-').map(Number);
  if (frequency === 'weekly') {
    const t = new Date(Date.UTC(y, m - 1, d + 7));
    return t.toISOString().slice(0, 10);
  }
  const months = frequency === 'yearly' ? 12 : 1;
  const idx = (m - 1) + months;
  const ny = y + Math.floor(idx / 12);
  const nm = idx % 12;
  const nd = Math.min(anchorDay || d, daysIn(ny, nm));
  return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
}

// Creates every entry that is due for these templates. Returns the number of entries created.
export async function materialize(templates, businessById) {
  const today = todayIso();
  let created = 0;
  for (const tpl of templates) {
    if (!tpl.active) continue;
    const business = businessById.get(tpl.business_id);
    if (!business) continue;
    const anchor = Number(String(tpl.start_date).slice(8, 10));
    let next = String(tpl.next_date).slice(0, 10);
    const end = tpl.end_date ? String(tpl.end_date).slice(0, 10) : null;
    let n = 0;
    while (next <= today && (!end || next <= end) && n < MAX_PER_RUN) {
      const currency = tpl.currency || business.currency || 'EUR';
      let conv;
      try { conv = await conversionFor(tpl.amount, currency, business.currency || 'EUR', next); }
      catch (e) { break; } // no rate right now: leave it for the next run instead of saving a wrong total
      const row = tpl.kind === 'income'
        ? { business_id: tpl.business_id, income_date: next, amount: tpl.amount, description: tpl.name, category: tpl.category, currency, recurring_id: tpl.id, ...conv }
        : { business_id: tpl.business_id, expense_date: next, amount: tpl.amount, vat_amount: tpl.vat_amount, merchant: tpl.name, category: tpl.category, currency, recurring_id: tpl.id, ...conv };
      const { error } = await supabaseAdmin.from(tpl.kind === 'income' ? 'income_entries' : 'expenses').insert(row);
      if (error && error.code !== '23505') throw new Error(`Could not create the repeating entry: ${error.message}`); // 23505 = already there
      if (!error) created += 1;
      next = nextDate(next, tpl.frequency, anchor);
      n += 1;
    }
    const finished = end && next > end;
    if (next !== String(tpl.next_date).slice(0, 10) || (finished && tpl.active)) {
      await supabaseAdmin.from('recurring_items').update({ next_date: next, ...(finished ? { active: false } : {}) }).eq('id', tpl.id);
    }
  }
  return created;
}

export async function runRecurringForBusiness(business) {
  const { data } = await supabaseAdmin.from('recurring_items').select('*')
    .eq('business_id', business.id).eq('active', true).lte('next_date', todayIso());
  return materialize(data || [], new Map([[business.id, business]]));
}

// Every business, for the daily job.
export async function runRecurringJob() {
  const { data: due } = await supabaseAdmin.from('recurring_items').select('*').eq('active', true).lte('next_date', todayIso());
  if (!due?.length) return 0;
  const ids = [...new Set(due.map((d) => d.business_id))];
  const { data: businesses } = await supabaseAdmin.from('businesses').select('id, currency').in('id', ids);
  return materialize(due, new Map((businesses || []).map((b) => [b.id, b])));
}
