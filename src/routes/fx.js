import { Router } from 'express';
import { requireAuth } from '../lib/auth.js';
import { route, httpError } from '../lib/ownership.js';
import { getRate, getLatestInto } from '../lib/fx.js';

// Exchange rates for the app: the suggested rate for an entry, and today's rates for the dashboard.
export const fxRouter = Router();
fxRouter.use(requireAuth);

fxRouter.get('/fx/rate', route(async (req, res) => {
  try {
    res.json(await getRate(req.query.from, req.query.to, req.query.date));
  } catch (err) {
    throw httpError(502, 'Could not get the exchange rate right now.');
  }
}));

fxRouter.get('/fx/latest', route(async (req, res) => {
  try {
    res.json({ rates: await getLatestInto(req.query.to) });
  } catch (err) {
    throw httpError(502, 'Could not get the exchange rates right now.');
  }
}));
