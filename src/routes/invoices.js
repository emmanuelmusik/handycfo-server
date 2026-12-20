import { Router } from 'express';
import { conversionFor } from '../lib/fx.js';
import { requireAuth } from '../lib/auth.js';
import { supabaseAdmin } from '../lib/supabaseAdmin.js';
import { getOwnedBusiness, getOwnedInvoice, route, httpError } from '../lib/ownership.js';
import { COUNTRIES } from '../lib/countries.js';
import { LANGS } from '../lib/invoiceI18n.js';
import { computeInvoice, fromCents, discountOf } from '../lib/invoiceMath.js';
import { sellerSnapshot, chooseMode, checkInvoice } from '../lib/invoiceRules.js';
import { loadItems, toCalcItems } from '../lib/invoiceService.js';

export const invoicesRouter = Router();
invoicesRouter.use(requireAuth);

const COUNTRY_CODES = new Set(COUNTRIES.map(([c]) => c));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCIES = ['EUR', 'USD', 'GBP'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (v, max) => {
  const s = String(v ?? '').trim().slice(0, max);
  return s || null;
};
const isDate = (v) => typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

// Validates what the app sent and works out every number on the server,
// so totals can never be wrong or tampered with.
function parseInvoice(body, business) {
  const b = body || {};
  const clientName = str(b.clientName, 120);
  if (!clientName) throw httpError(400, 'Add the customer name.');
  const clientEmail = str(b.clientEmail, 200);
  if (clientEmail && !EMAIL_RE.test(clientEmail)) throw httpError(400, 'The customer email address does not look right.');
  if (!isDate(b.issueDate)) throw httpError(400, 'Enter a valid invoice date.');
  if (!isDate(b.dueDate)) throw httpError(400, 'Enter a valid due date.');
  if (b.dueDate < b.issueDate) throw httpError(400, 'The due date can not be before the invoice date.');
  if (b.serviceDate && !isDate(b.serviceDate)) throw httpError(400, 'Enter a valid service date.');
  if (b.serviceEndDate && !isDate(b.serviceEndDate)) throw httpError(400, 'Enter a valid end date for the service period.');
  if (b.serviceDate && b.serviceEndDate && b.serviceEndDate < b.serviceDate) throw httpError(400, 'The service period ends before it starts.');

  const rawItems = Array.isArray(b.items) ? b.items : [];
  if (rawItems.length < 1) throw httpError(400, 'Add at least one line to the invoice.');
  if (rawItems.length > 50) throw httpError(400, 'An invoice can have at most 50 lines.');

  const taxEnabled = business.tax_mode === 'vat' || business.tax_mode === 'sales_tax';
  const items = rawItems.map((it, i) => {
    const description = str(it?.description, 1000);
    const quantity = Number(it?.quantity);
    const unitPrice = Number(it?.unitPrice);
    const taxRate = taxEnabled ? Number(it?.taxRate || 0) : 0;
    const discountPercent = Math.round(Number(it?.discountPercent || 0) * 100) / 100;
    if (!description) throw httpError(400, `Line ${i + 1} needs a description.`);
    if (!(quantity > 0) || quantity > 1_000_000) throw httpError(400, `Line ${i + 1}: enter a quantity above zero.`);
    if (!(unitPrice >= 0) || unitPrice > 1_000_000_000) throw httpError(400, `Line ${i + 1}: enter a valid price.`);
    if (!(taxRate >= 0 && taxRate <= 100)) throw httpError(400, `Line ${i + 1}: the tax rate must be between 0 and 100.`);
    if (!(discountPercent >= 0 && discountPercent <= 100)) throw httpError(400, `Line ${i + 1}: the discount must be between 0 and 100 %.`);
    const productId = UUID_RE.test(String(it?.productId || '')) ? String(it.productId) : null;
    const lineId = UUID_RE.test(String(it?.lineId || '')) ? String(it.lineId) : null;
    return { description, quantity, unitPrice, taxRate, discountPercent, productId, lineId };
  });

  const currency = CURRENCIES.includes(b.currency) ? b.currency : business.currency;
  const pricesIncludeTax = taxEnabled && !!b.pricesIncludeTax;
  let discountType = null; let discountValue = 0;
  if (b.discountType === 'percent' || b.discountType === 'amount') {
    const v = Math.round(Number(b.discountValue || 0) * 100) / 100;
    if (!(v >= 0)) throw httpError(400, 'Enter a valid discount.');
    if (b.discountType === 'percent' && v > 100) throw httpError(400, 'The discount can not be more than 100 %.');
    if (v > 0) { discountType = b.discountType; discountValue = v; }
  }
  const preCalc = computeInvoice(items, { includeTax: pricesIncludeTax, taxEnabled });
  if (discountType === 'amount' && Math.round(discountValue * 100) > preCalc.itemsTotalCents) throw httpError(400, 'The discount is larger than the invoice total.');
  const calc = computeInvoice(items, { includeTax: pricesIncludeTax, taxEnabled, discount: discountType ? { type: discountType, value: discountValue } : null });
  const clientCountry = COUNTRY_CODES.has(b.clientCountry) ? b.clientCountry : null;

  const fields = {
    client_contact_id: b.contactId || null,
    client_name: clientName,
    client_email: clientEmail,
    client_street: str(b.clientStreet, 120),
    client_postal_code: str(b.clientPostalCode, 20),
    client_city: str(b.clientCity, 80),
    client_region: str(b.clientRegion, 60),
    client_country: clientCountry,
    client_tax_id: str(b.clientTaxId, 40),
    issue_date: b.issueDate,
    due_date: b.dueDate,
    service_date: b.serviceDate || null,
    service_end_date: b.serviceEndDate && b.serviceEndDate !== b.serviceDate ? b.serviceEndDate : null,
    currency,
    language: LANGS.includes(b.language) ? b.language : (business.invoice_language || 'en'),
    notes: str(b.notes, 1000),
    prices_include_tax: pricesIncludeTax,
    discount_type: discountType,
    discount_value: discountValue,
    show_pictures: !!b.showPictures,
    tax_mode: business.tax_mode,
    amount: fromCents(calc.grossCents),
    net_amount: fromCents(calc.netCents),
    vat_amount: fromCents(calc.vatCents),
  };
  return { fields, items, calc, requestedMode: b.mode === 'full' ? 'full' : 'auto' };
}

async function checkAndMode(business, fields, items, calc, requestedMode, existingSnapshot) {
  const seller = existingSnapshot || sellerSnapshot(business);
  const mode = chooseMode({ seller, grossCents: calc.grossCents, currency: fields.currency, clientCountry: fields.client_country, requested: requestedMode });
  const result = checkInvoice({ seller, invoice: fields, items, mode, grossCents: calc.grossCents });
  return { mode, ...result };
}

// Saves the lines. A line keeps its own copy of the product picture: when a line already had one for
// the same product it is kept as it was; otherwise the product's current picture is copied in.
async function saveItems(invoiceId, items, business) {
  const wanted = [...new Set(items.map((it) => it.productId).filter(Boolean))];
  const products = new Map();
  if (wanted.length) {
    const { data } = await supabaseAdmin.from('products').select('id, image_thumb').eq('business_id', business.id).in('id', wanted);
    for (const p of data || []) products.set(p.id, p);
  }
  const { data: oldRows } = await supabaseAdmin.from('invoice_items').select('id, product_id, image_thumb').eq('invoice_id', invoiceId);
  const old = new Map((oldRows || []).map((r) => [r.id, r]));

  await supabaseAdmin.from('invoice_items').delete().eq('invoice_id', invoiceId);
  const rows = items.map((it, i) => {
    const product = it.productId ? products.get(it.productId) : null; // ignore products of other businesses
    const prev = it.lineId ? old.get(it.lineId) : null;
    const productId = product ? product.id : null;
    let image = null;
    if (prev?.image_thumb && (prev.product_id || null) === productId) image = prev.image_thumb;
    else if (product?.image_thumb) image = product.image_thumb;
    else if (prev?.image_thumb && !it.productId) image = prev.image_thumb; // product deleted since: keep the line's copy
    return {
      invoice_id: invoiceId, position: i, description: it.description,
      quantity: it.quantity, unit_price: it.unitPrice, tax_rate: it.taxRate, discount_percent: it.discountPercent || 0,
      product_id: productId, image_thumb: image,
    };
  });
  const { error } = await supabaseAdmin.from('invoice_items').insert(rows);
  if (error) throw new Error(`Could not save the invoice lines: ${error.message}`);
}

// Create an invoice. It is always saved as a draft; sending gives it its number.
invoicesRouter.post('/invoices', route(async (req, res) => {
  const business = await getOwnedBusiness(req.userId, req.body?.businessId);
  const { fields, items, calc, requestedMode } = parseInvoice(req.body, business);

  if (fields.client_contact_id) {
    const { data: c } = await supabaseAdmin.from('contacts').select('id').eq('id', fields.client_contact_id).eq('owner_id', req.userId).maybeSingle();
    if (!c) throw httpError(404, 'Contact not found');
  }

  const check = await checkAndMode(business, fields, items, calc, requestedMode, null);
  const { data: invoice, error } = await supabaseAdmin
    .from('invoices')
    .insert({ ...fields, business_id: business.id, status: 'Draft', invoice_mode: check.mode })
    .select('*').single();
  if (error) throw new Error(error.message);
  try {
    await saveItems(invoice.id, items, business);
  } catch (err) {
    await supabaseAdmin.from('invoices').delete().eq('id', invoice.id);
    throw err;
  }
  res.json({ invoice, mode: check.mode, missing: check.missing, warnings: check.warnings });
}));

// Edit an invoice. It stays editable after it has been sent: the status, the invoice number and
// the payment reference are kept, only the content changes (send it again to deliver the new version).
invoicesRouter.put('/invoices/:id', route(async (req, res) => {
  const inv = await getOwnedInvoice(req.userId, req.params.id);
  const business = await getOwnedBusiness(req.userId, inv.business_id);
  const { fields, items, calc, requestedMode } = parseInvoice(req.body, business);

  if (fields.client_contact_id) {
    const { data: c } = await supabaseAdmin.from('contacts').select('id').eq('id', fields.client_contact_id).eq('owner_id', req.userId).maybeSingle();
    if (!c) throw httpError(404, 'Contact not found');
  }

  const check = await checkAndMode(business, fields, items, calc, requestedMode, null);
  const update = { ...fields, invoice_mode: check.mode };
  if (inv.status === 'Paid') {
    // Keep the total in the business currency right when a paid invoice is changed.
    if (fields.currency === business.currency) { update.exchange_rate = 1; update.amount_base = fields.amount; }
    else if (fields.currency === inv.currency && inv.exchange_rate) { update.amount_base = Math.round(Number(fields.amount) * Number(inv.exchange_rate) * 100) / 100; }
    else {
      try { Object.assign(update, await conversionFor(fields.amount, fields.currency, business.currency, String(inv.paid_at || '').slice(0, 10))); }
      catch (e) { update.amount_base = null; update.exchange_rate = null; }
    }
  }
  const { data: invoice, error } = await supabaseAdmin
    .from('invoices').update(update).eq('id', inv.id).select('*').single();
  if (error) throw new Error(error.message);
  await saveItems(inv.id, items, business);
  res.json({ invoice, mode: check.mode, missing: check.missing, warnings: check.warnings });
}));

// What is still missing on a draft, without changing anything.
invoicesRouter.get('/invoices/:id/check', route(async (req, res) => {
  const inv = await getOwnedInvoice(req.userId, req.params.id);
  const business = await getOwnedBusiness(req.userId, inv.business_id);
  const items = toCalcItems(await loadItems(inv.id));
  const taxEnabled = business.tax_mode === 'vat' || business.tax_mode === 'sales_tax';
  const calc = computeInvoice(items, { includeTax: inv.prices_include_tax, taxEnabled, discount: discountOf(inv) });
  const check = await checkAndMode(business, inv, items, calc, inv.invoice_mode === 'full' ? 'full' : 'auto', inv.seller_snapshot);
  res.json({ mode: check.mode, missing: check.missing, warnings: check.warnings });
}));
