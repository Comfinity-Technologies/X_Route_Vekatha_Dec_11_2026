import { buildRouteDefinitionAnywhere } from '../shared/geocode.js';
import { fetchRoadSignals } from '../shared/roadRoute.js';

// The client's main roads. Their real traffic signals are looked up ahead of time and
// saved, so drivers on them see every signal at once instead of waiting minutes for the
// public map servers. Either direction works: Kanyakumari → Chennai reuses Chennai → Kanyakumari.
export const MAIN_ROUTES = [
  ['Trivandrum', 'Bengaluru'],
  ['Trivandrum', 'Chennai'],
  ['Trivandrum', 'Palakkad'],
  ['Palakkad', 'Coimbatore'],
  ['Coimbatore', 'Chennai'],
  ['Chennai', 'Bengaluru'],
  ['Chennai', 'Kanyakumari'],
  ['Chennai', 'Madurai'],
  ['Coimbatore', 'Madurai'],
  ['Coimbatore', 'Bengaluru'],
  ['Madurai', 'Trichy'],
];

/**
 * Looks up and saves the real signals of every main route, one after another (the public
 * servers ask for gentle use). Routes already saved in full are quick; a route with a
 * stretch missing gets only that stretch looked up again.
 */
export async function preloadMainRoutes({ log = () => {} } = {}) {
  const results = [];
  for (const [from, to] of MAIN_ROUTES) {
    const startedMs = Date.now();
    try {
      const route = await buildRouteDefinitionAnywhere(from, to);
      const signals = await fetchRoadSignals(route, { waitForGaps: true });
      const result = {
        route: `${from} → ${to}`,
        signals: signals ? signals.length : null,
        missingStretches: signals?.gaps?.length || 0,
        seconds: Math.round((Date.now() - startedMs) / 1000),
      };
      results.push(result);
      log(result);
    } catch (err) {
      const result = { route: `${from} → ${to}`, signals: null, error: err.message };
      results.push(result);
      log(result);
    }
  }
  return results;
}
