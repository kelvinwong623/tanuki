/* Tanuki — Smart Wardrobe & AI Outfit Stylist Frontend (Zero-Server-Storage Architecture)
 *
 * Clean ES module entry point. Feature implementations live under `./js/`:
 *   - `./js/state.js`                       Shared state, constants, DOM/error helpers, temp units
 *   - `./js/api_and_quota.js`               API client, tier/provider resolution, quota meters, user UI sync
 *   - `./js/color_and_items.js`             Color math, schema upgrades, About Me, subcategories
 *   - `./js/storage_sync.js`                Save overlay, IndexedDB/Drive sync, onboarding, starter bundle
 *   - `./js/image_processing.js`            Image compression, cutouts, photo quality, perceptual hashing
 *   - `./js/wardrobe_view.js`               Navigation, wardrobe filters/sort, bulk bar, catalog grid
 *   - `./js/item_modal.js`                  Modals, AI key modal, Item Detail (PDP) & Edit modal
 *   - `./js/upload_scan.js`                 Staged uploads, duplicate detection, batch scan & queue save
 *   - `./js/stylist_and_explore.js`         Outfit Stylist, swap modal, Explore lookbook, saved outfits
 *   - `./js/stats_view.js`                  Wardrobe analytics dashboard & wear-habits insights
 *   - `./js/calendar_and_shopcheck.js`      Outfit Calendar, photo matcher, Shop Fit Check
 *   - `./js/events_core_and_wardrobe.js`    Auth/nav, wardrobe, Item PDP, and upload/scan event bindings
 *   - `./js/events_stylist_and_features.js` Stats, stylist, trip, explore, calendar, settings, shop-check events
 */

import { bindGlobalErrorHandlers, actions } from "./js/state.js";
import { bootstrap } from "./js/storage_sync.js";
import { bindCoreAndWardrobeEvents } from "./js/events_core_and_wardrobe.js";
import {
  bindStylistAndFeatureEvents,
  renderSavedTrips,
} from "./js/events_stylist_and_features.js";

/**
 * Registers cross-module UI action hooks so decoupled modules can invoke late-bound renderers
 * without introducing circular evaluation dependencies.
 * @returns {void}
 */
function registerAppActions() {
  actions.renderSavedTrips = renderSavedTrips;
}

/**
 * Initializes the Tanuki frontend: attaches global error handlers, registers cross-module hooks,
 * binds all view event listeners, and runs the auth/storage bootstrap sequence.
 * @returns {Promise<void>}
 */
async function initApp() {
  bindGlobalErrorHandlers();
  registerAppActions();
  bindCoreAndWardrobeEvents();
  bindStylistAndFeatureEvents();
  await bootstrap();
}

initApp();
