/**
 * Sample prices for the presentation decks, in the editor and the dev player.
 *
 * The decks themselves are config library entries (presentation_deck roofing_itemized, roofing_options, siding, kitchen
 * and the rest; docs/architecture/config-library.md): ordinary paged DocModels edited on dev and copied to each
 * organization as a presentation module. Pages read them from /v1/config-library/read/presentation_deck. What is
 * left here is the stand-in live state a deck is shown with before an estimate has real prices, and how that sample
 * is re-priced when a choice changes (the server prices real estimates).
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FMRoofingPresentation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const card = (id, title, description, details, color, price_cents, selected) => ({ id, title, description, details, color: /^#/.test(color) ? color : '', swatch: /^#/.test(color) ? '' : color, price_cents, selected: !!selected });
  /** One whole package of three: what is in it, line by line. */
  const pack = (id, title, description, price_cents, highlights, selected) => ({ ...card(id, title, description, highlights.join(', ') + '.', '', price_cents, selected), highlights });
  const three = (id, title, ...packs) => [{ id, title, options: packs }];
  const METAL = 'linear-gradient(135deg,#e6e9ee,#b4bcc8)', WOOD = 'linear-gradient(135deg,#d9c9a8,#a68f63)', SKY = 'linear-gradient(135deg,#bfe0f2,#6fa8cc)', STONE = 'linear-gradient(135deg,#d7dde5,#9aa7b5)';

  /** Made-up prices for each deck (`metadata.presentation.deck`), so its slides are never empty in the editor. Data, one entry each. */
  const SAMPLES = {
    itemized: () => ({ base_cents: 412030, groups: [
      { id: 'shingle_profile', title: 'Shingles', options: [
        card('gaf_ns', 'GAF Timberline NS', 'Clean, classic architectural look.', 'A dependable laminated shingle in natural, even colors.', '#4a4d52', 974400),
        card('gaf_hd', 'GAF Timberline HDZ', 'More depth, and a wide nailing zone.', 'Darker shadow bands give it depth from the street, and the wide nailing zone helps every nail land where it holds best.', '#6f6354', 1089200, true),
        card('gaf_uhdz', 'GAF Timberline UHDZ', 'Thicker, with a bolder shadow line.', 'The thickest of the three, with the strongest shadow. It looks closest to wood shake from the street.', '#55606a', 1302000)
      ] },
      { id: 'underlayment_profile', title: 'Underlayment', options: [
        card('underlayment', 'Synthetic underlayment', 'Light, strong, hard to tear.', 'A woven sheet that covers the whole deck and keeps it dry if wind lifts a shingle.', '#c9d1da', 142800, true),
        card('gaf_feltbuster', 'GAF FeltBuster', 'Good grip, lies flat.', 'A synthetic sheet made to replace felt. It lies flatter, so the shingles do too.', '#aebbc9', 168000),
        card('gaf_tiger_paw', 'GAF Tiger Paw', 'Thicker and tougher.', 'A heavier sheet with a sure grip, for steep roofs and long jobs.', '#93a4b6', 226800)
      ] },
      { id: 'leak_barrier_profile', title: 'Ice and water barrier', options: [
        card('ice_water', 'Ice and water shield', 'Sticks down at eaves and valleys.', 'A self-sealing sheet for the places where water backs up. It closes around every nail.', '#3a4a60', 86400, true),
        card('gaf_weatherwatch', 'GAF WeatherWatch', 'A mineral surface with good grip.', 'The same protection with a rough mineral surface that is safer to walk on.', '#2f3d52', 104400),
        card('gaf_stormguard', 'GAF StormGuard', 'A smooth film surface.', 'A film-faced sheet that stays flat and seals well around pipes and walls.', '#26282c', 118800)
      ] }
    ], addons: [
      card('gutters', 'Seamless gutters', 'New aluminum gutters and downspouts.', 'Formed on site in one piece per side, in a color that matches your trim.', METAL, 248000),
      card('ridge_vent', 'Ridge vent', 'Keeps the attic cool and dry.', 'A low vent along the whole peak, hidden under the caps.', WOOD, 96000),
      card('skylight', 'New skylight flashing', 'Fresh metal around both skylights.', 'The skylights stay; the metal that keeps water out around them is new.', SKY, 72000)
    ] }),
    options: () => ({ base_cents: 0, groups: three('roof_package', 'Your roof',
      pack('good', 'Good', 'A dependable architectural roof at the lowest price.', 2030500, ['GAF Timberline NS', 'Synthetic underlayment', 'Ice and water shield']),
      pack('better', 'Better', 'More depth and color, with GAF parts throughout.', 2270600, ['GAF Timberline HDZ', 'GAF FeltBuster', 'GAF WeatherWatch', 'New ridge vent'], true),
      pack('best', 'Best', 'The thickest shingle and the toughest underlayment.', 2656300, ['GAF Timberline UHDZ', 'GAF Tiger Paw', 'GAF WeatherWatch', 'New ridge vent', 'New pipe boots'])),
    addons: [card('gutters', 'Seamless gutters', 'New aluminum gutters along the eaves.', 'Formed on site in one piece per side.', METAL, 282200), card('guards', 'Gutter guards', 'Water in, leaves out.', 'Fine steel mesh over every gutter.', STONE, 171000), card('skylight', 'New skylight flashing', 'Fresh metal around the glass.', 'The skylight stays; the metal around it is new.', SKY, 72000)] }),
    gutters: () => ({ base_cents: 61000, groups: [
      { id: 'gutter_size', title: 'Gutters', options: [
        card('five_inch', '5 in seamless', 'Right for most homes.', 'The common size, formed on site in one piece per side.', '#e3e5e6', 231000, true),
        card('six_inch', '6 in seamless', 'For big or steep roofs.', 'Carries noticeably more water, with larger downspouts.', '#cfd3d6', 305000),
        card('copper', '6 in copper', 'Ages with the house.', 'Real copper with soldered corners. It turns brown, then green.', '#b06a42', 960000)
      ] },
      { id: 'gutter_guard', title: 'Guards', options: [
        card('none', 'No guards', 'Cleaned by hand.', 'Fine where there are few trees. Plan on cleaning them each fall.', '#e5e7ea', 0),
        card('mesh', 'Micro-mesh', 'Water in, grit and leaves out.', 'Fine steel mesh that stops even roof grit.', '#b4b9bd', 171000, true),
        card('hood', 'Curved hood', 'Leaves slide off the front.', 'Water follows the curve into the gutter; leaves fall to the ground.', '#eceeed', 224000)
      ] }
    ], addons: [card('fascia', 'New fascia boards', 'Solid wood behind the gutters.', 'We replace the board the gutters hang on, and paint or wrap it.', WOOD, 88000), card('drains', 'Buried drain lines', 'Water carried to the yard.', 'Downspouts connect to pipe that lets the water out away from the house.', STONE, 142000)] }),
    siding: () => ({ base_cents: 0, groups: three('siding_package', 'Your siding',
      pack('good', 'Good', 'Clean lines and very little upkeep.', 1890000, ['Alside vinyl siding', 'New house wrap', 'Aluminum trim']),
      pack('better', 'Better', 'The look of cedar in engineered wood.', 2560000, ['LP SmartSide lap siding', 'New house wrap', 'Matching wood trim', 'New vents and light blocks'], true),
      pack('best', 'Best', 'Fiber cement with baked-on color.', 3180000, ['HardiePlank lap siding', 'Tyvek HomeWrap', 'HardieTrim boards', 'New vents and light blocks', 'Taped window openings'])),
    addons: [card('stone', 'Stone at the base', 'Ledge stone along the front.', 'Three feet of stone veneer across the front of the house.', STONE, 540000), card('shutters', 'New shutters', 'A pair for each front window.', 'Sized to the window, in a color you pick.', WOOD, 124000), card('soffit', 'Soffit and fascia', 'Closes the roof edge in metal.', 'Vented soffit and wrapped fascia, so there is nothing left to paint.', METAL, 310000)] }),
    windows_doors: () => ({ base_cents: 0, groups: three('window_package', 'Your windows',
      pack('good', 'Good', 'Vinyl frames that never need paint.', 1140000, ['Pella 250 Series', 'Double pane glass', 'New inside trim']),
      pack('better', 'Better', 'Wood inside, protected outside.', 1680000, ['Andersen 400 Series', 'Double pane glass', 'New inside and outside trim', 'Screens for every window'], true),
      pack('best', 'Best', 'Fiberglass outside, real wood inside.', 2090000, ['Marvin Elevate', 'Double pane glass', 'New inside and outside trim', 'Screens for every window', 'Painted or stained inside'])),
    addons: [card('entry', 'New front door', 'Fiberglass or steel, in your color.', 'A new door in a new frame, with weather seals and a lock.', WOOD, 389000), card('garage', 'New garage door', 'Insulated steel with windows.', 'Door, tracks and springs, with the old one taken away.', METAL, 312000), card('patio', 'New patio door', 'Wide glass that slides easily.', 'A sliding door in the same finish as your windows.', SKY, 445000)] }),
    painting: () => ({ base_cents: 0, groups: three('paint_package', 'Your paint job',
      pack('good', 'Good', 'A fresh coat in the color you have.', 540000, ['Wash and scrape', 'Spot primer', 'One coat on siding', 'One coat on trim']),
      pack('better', 'Better', 'A new color with full prep.', 790000, ['Wash, scrape and sand', 'New sealant', 'Primer on bare wood', 'Two coats on siding', 'Two coats on trim'], true),
      pack('best', 'Best', 'Our most careful prep and top-line paint.', 1060000, ['Everything in Better', 'Full primer coat', 'Top-line paint', 'Doors and shutters', 'Small wood repairs'])),
    addons: [card('deck', 'Stain the deck', 'Cleaned, sanded and stained.', 'Two coats of stain on boards, rails and steps.', WOOD, 168000), card('garage_floor', 'Garage floor coating', 'Tough, bright and easy to sweep.', 'The concrete is ground, patched and coated.', STONE, 235000), card('front_door', 'Front door in a new color', 'Small change, big welcome.', 'Sanded smooth and sprayed or brushed in two coats.', 'linear-gradient(135deg,#8a4640,#5e2b27)', 38000)] }),
    kitchen: () => ({ base_cents: 0, groups: three('kitchen_package', 'Your kitchen',
      pack('good', 'Good', 'New surfaces in the layout you have.', 2890000, ['Shaker cabinets', 'Formica counters', 'Subway tile', 'New sink and faucet']),
      pack('better', 'Better', 'An island and stone counters.', 4460000, ['Shaker cabinets', 'MSI quartz counters', 'Tile to the ceiling', 'Island with seating', 'New lighting'], true),
      pack('best', 'Best', 'Natural stone and more storage.', 6120000, ['Cabinets to the ceiling', 'MSI marble counters', 'Handmade-look tile', 'Large island', 'New lighting and outlets'])),
    addons: [card('under_lights', 'Lights under the cabinets', 'No more working in your own shadow.', 'Slim lights with a dimmer, wired in.', SKY, 98000), card('pantry', 'Pull-out pantry', 'See everything at once.', 'A tall cabinet with shelves that slide out to you.', WOOD, 164000), card('floor', 'New floor', 'Runs under everything.', 'Waterproof plank, laid before the cabinets go in.', 'linear-gradient(135deg,#d3b48a,#a88457)', 372000)] }),
    bath: () => ({ base_cents: 0, groups: three('bath_package', 'Your bathroom',
      pack('good', 'Good', 'A new tub and shower in the same place.', 1540000, ['Kohler Archer tub', 'Subway tile to the ceiling', 'New vanity', 'New fixtures']),
      pack('better', 'Better', 'A walk-in shower with clear glass.', 2280000, ['Walk-in shower and bench', 'Full waterproofing', 'Hexagon tile floor', 'Double vanity', 'New lighting'], true),
      pack('best', 'Best', 'A tub of its own under the window.', 2960000, ['Freestanding tub', 'Full waterproofing', 'Marble tile', 'Double vanity', 'New lighting and fan'])),
    addons: [card('heat', 'Heated floor', 'Warm tile on cold mornings.', 'A thin heating mat under the tile, on its own timer.', 'linear-gradient(135deg,#e8c9a8,#c98f5f)', 142000), card('niche', 'Shower niche', 'A shelf built into the wall.', 'Waterproofed and tiled to match.', STONE, 42000), card('fan', 'Quiet fan', 'Takes the steam out.', 'Vented outdoors, with a timer.', METAL, 61000)] })
  };
  /** A stand-in live state, for previews and the editor before real prices exist. */
  function sampleState(deck) { return { ...(SAMPLES[deck] || SAMPLES.itemized)(), totals: {} }; }
  /** Recompute a sample state's totals from its choices (the server does this for real estimates). */
  function priceSample(state) {
    const picked = (state.groups || []).reduce((sum, group) => sum + (Number(((group.options || []).find((entry) => entry.selected) || {}).price_cents) || 0), 0);
    const extras = (state.addons || []).filter((entry) => entry.selected).reduce((sum, entry) => sum + (Number(entry.price_cents) || 0), 0);
    const total = (Number(state.base_cents) || 0) + picked + extras;
    const deposit = Math.round(total * 0.3 / 100) * 100;
    state.totals = { subtotal_cents: total, tax_cents: 0, total_cents: total, deposit_cents: deposit, balance_cents: total - deposit };
    return state;
  }

  return { sampleState, priceSample };
});
