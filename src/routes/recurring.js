import { Router } from 'express';
import { requireAuth } from '../lib/auth.js';
import { supabaseAdmin } from '../lib/supabaseAdmin.js';
import { getOwnedBusiness, route, httpError } from '../lib/ownership.js';
import { isIsoDate, todayIso, nextDate, runRecurringForBusiness } from '../lib/recurring.js';

// Repeating income and expenses (weekly / monthly / yearly). Reading is done by the app directly
// (Row Level Security); writing goes through here so ownership is checked and entries are created.
export const recurringRouter = Router();
recurringRouter.use(requireAuth);

const FREQUENCIES = ['weekly', 'monthly', 'yearly'];
const MAX_TEMPLATES = 100;
const clean = (v, max) => String(v ?? '').trim().slice(0, max);

// The date of the nth entry (n counts the first one), for "ends after N entries".
function endFromCount(start, frequency, n) {
  const count = Math.floor(Number(n));
  if (!(count >= 1 && count <= 1000)) throw httpError(400, 'Enter a number of entries between 1 and 1000.');
  const anchor = Number(String(start).slice(8, 10));
  let d = String(start).slice(0, 10);
  for (let i = 1; i < count; i += 1) d = nextDate(d, frequency, anchor);
  return d;
}

function parseTemplate(b, { partial = false } = {}) {
  const out = {};
  const name = clean(b.name, 200);
  if (!partial || 'name' in b) { if (!name) throw httpError(400, 'Give it a name.'); out.name = name; }
  if (!partial || 'category' in b) { const c = clean(b.category, 60); if (!c) throw httpError(400, 'Choose a category.'); out.category = c; }
  if (!partial || 'amount' in b) {
    const a = Math.round(Number(b.amount) * 100) / 100;
    if (!(a > 0) || a >= 1_000_000_000) throw httpError(400, 'Enter a valid amount.');
    out.amount = a;
  }
  if (!partial || 'vatAmount' in b) {
    const v = Math.round(Number(b.vatAmount || 0) * 100) / 100;
    if (!(v >= 0) || (out.amount != null && v > out.amount)) throw httpError(400, 'Enter a valid VAT amount, or leave it empty.');
    out.vat_amount = v;
  }
  if (!partial || 'frequency' in b) {
    if (!FREQUENCIES.includes(b.frequency)) throw httpError(400, 'Choose how often it repeats.');
    out.frequency = b.frequency;
  }
  if ('currency' in b) {
    const c = String(b.currency || '').toUpperCase();
    if (c && !['EUR', 'USD', 'GBP'].includes(c)) throw httpError(400, 'Unknown currency.');
    out.currency = c || null;
  }
  if ('endDate' in b) {
    if (b.endDate && !isIsoDate(b.endDate)) throw httpError(400, 'The end date is not valid.');
    out.end_date = b.endDate || null;
  }
  return out;
}

async function getOwnedTemplate(userId, id) {
  const { data } = await supabaseAdmin.from('recurring_items').select('*').eq('id', id).maybeSingle();
  if (!data) throw httpError(404, 'Not found');
  const business = await getOwnedBusiness(userId, data.business_id);
  return { tpl: data, business };
}

recurringRouter.post('/recurring', route(async (req, res) => {
  const business = await getOwnedBusiness(req.userId, req.body?.businessId);
  const kind = req.body?.kind;
  if (kind !== 'income' && kind !== 'expense') throw httpError(400, 'Unknown kind.');
  const fields = parseTemplate(req.body);
  if (kind === 'income') { fields.vat_amount = 0; delete fields.currency; }
  if (!isIsoDate(req.body?.startDate)) throw httpError(400, 'Choose a start date.');
  if (fields.end_date && fields.end_date < req.body.startDate) throw httpError(400, 'The end date is before the start date.');
  if (req.body?.occurrences) fields.end_date = endFromCount(req.body.startDate, fields.frequency, req.body.occurrences);
  // Turning an existing entry into a repeating one: the entry stays and becomes the first of the series.
  let source = null;
  if (req.body?.sourceId) {
    const table = kind === 'income' ? 'income_entries' : 'expenses';
    const { data } = await supabaseAdmin.from(table).select('id, business_id, recurring_id').eq('id', req.body.sourceId).maybeSingle();
    if (!data || data.business_id !== business.id) throw httpError(404, 'Entry not found');
    if (data.recurring_id) throw httpError(400, 'This entry already repeats.');
    source = { table, id: data.id };
  }
  const { count } = await supabaseAdmin.from('recurring_items').select('id', { count: 'exact', head: true }).eq('business_id', business.id);
  if ((count || 0) >= MAX_TEMPLATES) throw httpError(400, `You can keep up to ${MAX_TEMPLATES} repeating items.`);
  const { data, error } = await supabaseAdmin.from('recurring_items')
    .insert({
      ...fields, kind, business_id: business.id, start_date: req.body.startDate,
      next_date: source ? nextDate(req.body.startDate, fields.frequency, Number(req.body.startDate.slice(8, 10))) : req.body.startDate,
    })
    .select('*').single();
  if (error) throw new Error(error.message);
  if (source) await supabaseAdmin.from(source.table).update({ recurring_id: data.id }).eq('id', source.id);
  const created = await runRecurringForBusiness(business); // the first entry appears right away when it is due
  res.json({ item: data, created });
}));

recurringRouter.put('/recurring/:id', route(async (req, res) => {
  const { tpl, business } = await getOwnedTemplate(req.userId, req.params.id);
  const fields = parseTemplate(req.body || {}, { partial: true });
  if (tpl.kind === 'income') { delete fields.vat_amount; delete fields.currency; }
  if (req.body?.occurrences) fields.end_date = endFromCount(tpl.start_date, fields.frequency || tpl.frequency, req.body.occurrences);
  if ('active' in (req.body || {})) fields.active = !!req.body.active;
  if (fields.end_date && fields.end_date < String(tpl.start_date).slice(0, 10)) throw httpError(400, 'The end date is before the start date.');
  // Resuming a paused item never back-fills the pause: it continues from today.
  if (fields.active && !tpl.active && String(tpl.next_date).slice(0, 10) < todayIso()) {
    const { nextDate } = await import('../lib/recurring.js');
    let n = String(tpl.next_date).slice(0, 10); const anchor = Number(String(tpl.start_date).slice(8, 10));
    for (let i = 0; i < 2000 && n < todayIso(); i += 1) n = nextDate(n, fields.frequency || tpl.frequency, anchor);
    fields.next_date = n;
  }
  const { data, error } = await supabaseAdmin.from('recurring_items').update(fields).eq('id', tpl.id).select('*').single();
  if (error) throw new Error(error.message);
  const created = await runRecurringForBusiness(business);
  res.json({ item: data, created });
}));

// Deleting a repeating item stops it. Entries it already created stay.
recurringRouter.delete('/recurring/:id', route(async (req, res) => {
  const { tpl } = await getOwnedTemplate(req.userId, req.params.id);
  const { error } = await supabaseAdmin.from('recurring_items').delete().eq('id', tpl.id);
  if (error) throw new Error(error.message);
  res.json({ ok: true });
}));

// The app calls this when a page opens, so entries are up to date even if the daily job has not run yet.
recurringRouter.post('/recurring/run', route(async (req, res) => {
  const business = await getOwnedBusiness(req.userId, req.body?.businessId);
  res.json({ created: await runRecurringForBusiness(business) });
}));
