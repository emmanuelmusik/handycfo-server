import { Router } from 'express';
import { requireAuth } from '../lib/auth.js';
import { supabaseAdmin } from '../lib/supabaseAdmin.js';
import { getOwnedBusiness, route, httpError } from '../lib/ownership.js';

// The products and services list of a business. Reading is done by the app directly (Row Level
// Security); writing goes through here so ownership is always checked.
export const productsRouter = Router();
productsRouter.use(requireAuth);

const MAX_PRODUCTS = 500;
const IMAGE_RE = /^data:image\/(png|jpeg|jpg);base64,[A-Za-z0-9+/=]+$/;

const clean = (v, max) => String(v ?? '').trim().slice(0, max);

export function parseProduct(body) {
  const b = body || {};
  const name = clean(b.name, 120);
  if (!name) throw httpError(400, 'Give the product a name.');
  const description = clean(b.description, 1000) || null;
  const unitPrice = Math.round(Number(b.unitPrice || 0) * 100) / 100;
  const taxRate = Math.round(Number(b.taxRate || 0) * 100) / 100;
  if (!(unitPrice >= 0) || unitPrice > 1_000_000_000) throw httpError(400, 'Enter a valid price.');
  if (!(taxRate >= 0 && taxRate <= 100)) throw httpError(400, 'The tax rate must be between 0 and 100.');
  let imageThumb = null;
  if (b.imageThumb) {
    imageThumb = String(b.imageThumb);
    if (imageThumb.length > 60000 || !IMAGE_RE.test(imageThumb)) throw httpError(400, 'That picture could not be used. Try another one.');
  }
  return { name, description, unit_price: unitPrice, tax_rate: taxRate, image_thumb: imageThumb };
}

async function getOwnedProduct(userId, productId) {
  const { data, error } = await supabaseAdmin.from('products').select('*').eq('id', productId).maybeSingle();
  if (error) throw httpError(500, 'Could not load the product');
  if (!data) throw httpError(404, 'Product not found');
  await getOwnedBusiness(userId, data.business_id); // 404 unless the caller owns the business
  return data;
}

productsRouter.post('/products', route(async (req, res) => {
  const business = await getOwnedBusiness(req.userId, req.body?.businessId);
  const fields = parseProduct(req.body);
  const { count } = await supabaseAdmin.from('products').select('id', { count: 'exact', head: true }).eq('business_id', business.id);
  if ((count || 0) >= MAX_PRODUCTS) throw httpError(400, `You can keep up to ${MAX_PRODUCTS} products.`);
  const { data, error } = await supabaseAdmin.from('products').insert({ ...fields, business_id: business.id }).select('*').single();
  if (error) throw new Error(error.message);
  res.json({ product: data });
}));

productsRouter.put('/products/:id', route(async (req, res) => {
  const existing = await getOwnedProduct(req.userId, req.params.id);
  const fields = parseProduct(req.body);
  // The picture is only replaced or removed when the app says so (imageThumb present in the body).
  if (!('imageThumb' in (req.body || {}))) delete fields.image_thumb;
  const { data, error } = await supabaseAdmin.from('products')
    .update({ ...fields, updated_at: new Date().toISOString() }).eq('id', existing.id).select('*').single();
  if (error) throw new Error(error.message);
  res.json({ product: data });
}));

productsRouter.delete('/products/:id', route(async (req, res) => {
  const existing = await getOwnedProduct(req.userId, req.params.id);
  const { error } = await supabaseAdmin.from('products').delete().eq('id', existing.id);
  if (error) throw new Error(error.message);
  res.json({ ok: true });
}));
