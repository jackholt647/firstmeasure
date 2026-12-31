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

  /** A small drawing for each extra: a photo of the real thing takes its place in an estimate. */
  const box = (x, y, w, h, fill, more = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" ${more}/>`, shape = (d, fill, more = '') => `<path d="${d}" fill="${fill}" ${more}/>`;
  const rows = (count, line) => Array.from({ length: count }, (_, at) => line(at)).join('');
  const sky = box(0, 0, 480, 320, '#cfe3f1'), wall = box(0, 0, 480, 320, '#ece7df'), lap = box(0, 0, 480, 320, '#dfe5ea') + rows(9, (at) => box(0, 34 + at * 36, 480, 3, '#c3ccd4'));
  const tab = (x, y, tone) => box(x, y, 58, 26, tone), shingles = (top) => rows(8, (row) => rows(10, (at) => tab(at * 60 - (row % 2) * 30 - 10, top + row * 28, ['#4b5058', '#565c65', '#434850'][(row * 3 + at * 2) % 3])));
  const eave = lap + shape('M0 0H480V92H0Z', '#4b5058') + rows(3, (row) => rows(9, (at) => tab(at * 60 - (row % 2) * 30, 4 + row * 29, ['#4b5058', '#5a606a', '#434850'][(row + at) % 3])));
  const gutter = (deep, tone, line) => eave + box(0, 92, 480, 14, '#fff') + shape(`M0 104H480V${92 + deep}Q480 ${108 + deep} 464 ${108 + deep}H0Z`, tone) + box(0, 104, 480, 5, line) + box(372, 106 + deep, 34, 220, tone) + box(398, 106 + deep, 8, 220, line);
  const window4 = (x, y, w, h) => box(x - 10, y - 10, w + 20, h + 20, '#fff') + box(x, y, w, h, '#8fb3c9') + shape(`M${x} ${y + h}L${x + w * .7} ${y}H${x + w}V${y + h * .2}L${x + w * .3} ${y + h}Z`, '#a9c8da') + box(x + w / 2 - 4, y, 8, h, '#fff') + box(x, y + h / 2 - 4, w, 8, '#fff');
  const door = (x, y, w, h, fill, line) => box(x - 12, y - 12, w + 24, h + 12, '#fff') + box(x, y, w, h, fill) + rows(2, (row) => rows(2, (at) => box(x + 14 + at * (w / 2 - 4), y + 16 + row * (h / 2 - 6), w / 2 - 24, h / 2 - 28, 'none', `stroke="${line}" stroke-width="4"`))) + `<circle cx="${x + w - 12}" cy="${y + h / 2}" r="6" fill="#e0c27a"/>`;
  const planks = (top, tones) => rows(6, (row) => rows(4, (at) => box(at * 170 - (row % 3) * 60, top + row * 34, 168, 32, tones[(row * 2 + at) % tones.length])));
  const tiles = (tone, line) => box(0, 0, 480, 320, line) + rows(7, (row) => rows(5, (at) => box(at * 122 - (row % 2) * 61, row * 48, 118, 44, tone)));
  const OAK = ['#c9a578', '#bf9a6b', '#d2b087'], DRAWN = {
    gutters: gutter(38, '#f7f8f9', '#cfd6dc'), gutters_large: gutter(60, '#f7f8f9', '#cfd6dc'), gutters_copper: gutter(60, '#b8703f', '#8d5029'),
    leaves: gutter(48, '#f7f8f9', '#cfd6dc') + rows(9, (at) => shape(`M${20 + at * 52} ${98 + (at % 3) * 5}q26-30 50-6q-24 26-50 6Z`, ['#c07a35', '#a85f2a', '#8a6b3a'][at % 3])),
    hood: eave + shape('M0 84Q240 80 480 84V108Q480 128 466 132H0Z', '#eceeed') + box(0, 112, 480, 3, '#c5cbd0') + shape('M0 140H480V160Q480 172 464 172H0Z', '#f7f8f9') + shape('M120 60q26-22 44 4q-24 18-44-4Z', '#c07a35') + shape('M300 170q22 14 20 40q-24-12-20-40Z', '#a85f2a'),
    guards: eave + box(0, 88, 480, 20, '#9aa4ad') + rows(60, (at) => box(at * 8, 88, 2, 20, '#707b85')) + shape('M0 108H480V140Q480 152 464 152H0Z', '#f7f8f9') + shape('M90 70q26-22 44 4q-24 18-44-4Z', '#c07a35') + shape('M286 60q22-24 44-2q-20 22-44 2Z', '#a85f2a'),
    ridge_vent: sky + shape('M240 60L560 320H-80Z', '#4b5058') + rows(6, (at) => shape(`M${240 - 46 * at - 40} ${100 + at * 38}L${240 + 46 * at + 40} ${100 + at * 38}`, 'none', 'stroke="#363a41" stroke-width="4"')) + shape('M240 34L330 104L316 118L240 60L164 118L150 104Z', '#2f3339') + shape('M178 100q-26-30-6-58M302 100q26-30 6-58', 'none', 'stroke="#fff" stroke-width="6" stroke-linecap="round"'),
    skylight: shingles(96) + shingles(-128) + box(128, 58, 224, 196, '#8a9299') + box(146, 74, 188, 164, '#30353b') + box(158, 86, 164, 140, '#9cc4dc') + shape('M158 226L270 86H322V110L228 226Z', '#bcdaea'),
    fascia: eave + box(0, 92, 480, 62, '#d9bd8f') + rows(3, (at) => box(0, 106 + at * 16, 480, 2, '#c4a573')) + box(0, 154, 480, 24, '#f4f5f6'),
    drains: sky + box(0, 150, 480, 170, '#8a6b4c') + box(0, 134, 480, 26, '#7ea35c') + box(70, 0, 40, 176, '#f4f5f6') + shape('M90 176V214Q90 236 116 236L480 262', 'none', 'stroke="#33383e" stroke-width="30"'),
    stone: box(0, 0, 480, 320, '#dfe5ea') + rows(4, (at) => box(0, 20 + at * 30, 480, 3, '#c3ccd4')) + box(0, 132, 480, 188, '#6f6a63') + rows(7, (row) => rows(6, (at) => box(at * 104 - (row % 2) * 46, 136 + row * 27, 96 - ((row + at) % 3) * 10, 23, ['#a39a8c', '#8d867a', '#b5ab9b', '#978c7c'][(row * 2 + at) % 4], 'rx="4"'))),
    shutters: lap + window4(170, 60, 140, 200) + rows(2, (side) => box(92 + side * 232, 50, 64, 220, '#2f4a5c') + rows(13, (at) => box(100 + side * 232, 62 + at * 15.5, 48, 4, '#1f3442'))),
    soffit: sky + shape('M0 0H480V70H0Z', '#4b5058') + box(0, 70, 480, 44, '#fff') + shape('M0 114H480L420 200H0Z', '#e6eaee') + rows(16, (at) => box(at * 30 + 6, 122, 3, 70, '#c2cad2')) + box(0, 200, 480, 120, '#cfd8df'),
    front_door: lap + door(180, 40, 120, 280, '#7b2f2b', '#5e211e') + box(150, 304, 180, 16, '#b9b2a7'),
    garage: lap + box(70, 70, 340, 250, '#fff') + box(82, 82, 316, 238, '#e9ecef') + rows(4, (at) => box(82, 140 + at * 60, 316, 4, '#c4cbd2')) + rows(4, (at) => box(92 + at * 76, 92, 66, 38, '#8fb3c9')) + rows(3, (row) => rows(4, (at) => box(94 + at * 76, 154 + row * 60, 62, 36, 'none', 'stroke="#d2d8dd" stroke-width="4"'))),
    patio: wall + window4(80, 40, 320, 260) + box(236, 30, 14, 280, '#fff') + box(222, 150, 6, 46, '#5b6570') + box(0, 306, 480, 14, '#c0a27a'),
    deck: sky + box(0, 110, 480, 30, '#7ea35c') + planks(130, ['#a8714a', '#9d6641', '#b27b52']) + box(0, 58, 480, 12, '#8d5a38') + rows(16, (at) => box(at * 32 + 8, 70, 8, 66, '#9d6641')),
    garage_floor: box(0, 0, 480, 150, '#e4e8ec') + shape('M0 150H480V320H0Z', '#8d97a1') + rows(90, (at) => box((at * 83) % 480, 156 + (at * 47) % 160, 6, 4, ['#5d6771', '#c3cbd3', '#e9edf0'][at % 3])) + shape('M60 150L0 260V150Z', '#a4aeb8'),
    lights: wall + box(0, 0, 480, 120, '#3e5a53') + rows(2, (at) => box(238 + at * 6, 0, 2, 120, '#2e453f')) + shape('M40 126H440L480 262H0Z', '#fff2c9') + box(60, 120, 360, 7, '#ffd97a') + box(0, 262, 480, 18, '#f7f7f5') + box(0, 280, 480, 40, '#3e5a53'),
    pantry: wall + box(120, 0, 240, 320, '#3e5a53') + box(150, 20, 180, 290, '#d7b88e') + rows(4, (row) => box(156, 82 + row * 72, 168, 8, '#b08f63') + rows(4, (at) => box(166 + at * 39, 38 + row * 72, 28, 44, ['#c9553d', '#e5b64c', '#7b9a6b', '#f1ece2'][(row + at) % 4], 'rx="4"'))),
    floor: wall + box(0, 90, 480, 14, '#fff') + planks(104, OAK) + box(0, 308, 480, 12, OAK[0]),
    heat: tiles('#e4e0d8', '#cfc9be') + rows(4, (at) => shape(`M60 ${70 + at * 58}q45-34 90 0t90 0t90 0t90 0`, 'none', 'stroke="#e0733a" stroke-width="9" stroke-linecap="round" opacity=".75"')),
    niche: tiles('#f3f3f0', '#d5d6d2') + box(120, 90, 240, 140, '#b9bcb6') + box(132, 102, 216, 122, '#dfe0db') + box(160, 134, 34, 86, '#3e5a53', 'rx="6"') + box(206, 152, 34, 68, '#c9a578', 'rx="6"') + box(268, 176, 56, 44, '#fff', 'rx="8"'),
    fan: wall + box(130, 60, 220, 200, '#fff', 'rx="18"') + rows(8, (at) => box(156, 86 + at * 20, 168, 8, '#cdd3d9', 'rx="4"'))
  };
  /** A choice with its drawing. */
  const extra = (picture, id, title, description, details, price_cents, selected) => ({ ...card(id, title, description, details, '', price_cents, selected), image_url: `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" preserveAspectRatio="xMidYMid slice">${DRAWN[picture]}</svg>`)}` });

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
      extra('gutters', 'gutters', 'Seamless gutters', 'New aluminum gutters and downspouts.', 'Formed on site in one piece per side, in a color that matches your trim.', 248000),
      extra('ridge_vent', 'ridge_vent', 'Ridge vent', 'Keeps the attic cool and dry.', 'A low vent along the whole peak, hidden under the caps.', 96000),
      extra('skylight', 'skylight', 'New skylight flashing', 'Fresh metal around both skylights.', 'The skylights stay; the metal that keeps water out around them is new.', 72000)
    ] }),
    options: () => ({ base_cents: 0, groups: three('roof_package', 'Your roof',
      pack('good', 'Good', 'A dependable architectural roof at the lowest price.', 2030500, ['GAF Timberline NS', 'Synthetic underlayment', 'Ice and water shield']),
      pack('better', 'Better', 'More depth and color, with GAF parts throughout.', 2270600, ['GAF Timberline HDZ', 'GAF FeltBuster', 'GAF WeatherWatch', 'New ridge vent'], true),
      pack('best', 'Best', 'The thickest shingle and the toughest underlayment.', 2656300, ['GAF Timberline UHDZ', 'GAF Tiger Paw', 'GAF WeatherWatch', 'New ridge vent', 'New pipe boots'])),
    addons: [extra('gutters', 'gutters', 'Seamless gutters', 'New aluminum gutters along the eaves.', 'Formed on site in one piece per side.', 282200), extra('guards', 'guards', 'Gutter guards', 'Water in, leaves out.', 'Fine steel mesh over every gutter.', 171000), extra('skylight', 'skylight', 'New skylight flashing', 'Fresh metal around the glass.', 'The skylight stays; the metal around it is new.', 72000)] }),
    gutters: () => ({ base_cents: 61000, groups: [
      { id: 'gutter_size', title: 'Gutters', options: [
        extra('gutters', 'five_inch', '5 in seamless', 'Right for most homes.', 'The common size, formed on site in one piece per side.', 231000, true),
        extra('gutters_large', 'six_inch', '6 in seamless', 'For big or steep roofs.', 'Carries noticeably more water, with larger downspouts.', 305000),
        extra('gutters_copper', 'copper', '6 in copper', 'Ages with the house.', 'Real copper with soldered corners. It turns brown, then green.', 960000)
      ] },
      { id: 'gutter_guard', title: 'Guards', options: [
        extra('leaves', 'none', 'No guards', 'Cleaned by hand.', 'Fine where there are few trees. Plan on cleaning them each fall.', 0),
        extra('guards', 'mesh', 'Micro-mesh', 'Water in, grit and leaves out.', 'Fine steel mesh that stops even roof grit.', 171000, true),
        extra('hood', 'hood', 'Curved hood', 'Leaves slide off the front.', 'Water follows the curve into the gutter; leaves fall to the ground.', 224000)
      ] }
    ], addons: [extra('fascia', 'fascia', 'New fascia boards', 'Solid wood behind the gutters.', 'We replace the board the gutters hang on, and paint or wrap it.', 88000), extra('drains', 'drains', 'Buried drain lines', 'Water carried to the yard.', 'Downspouts connect to pipe that lets the water out away from the house.', 142000)] }),
    siding: () => ({ base_cents: 0, groups: three('siding_package', 'Your siding',
      pack('good', 'Good', 'Clean lines and very little upkeep.', 1890000, ['Alside vinyl siding', 'New house wrap', 'Aluminum trim']),
      pack('better', 'Better', 'The look of cedar in engineered wood.', 2560000, ['LP SmartSide lap siding', 'New house wrap', 'Matching wood trim', 'New vents and light blocks'], true),
      pack('best', 'Best', 'Fiber cement with baked-on color.', 3180000, ['HardiePlank lap siding', 'Tyvek HomeWrap', 'HardieTrim boards', 'New vents and light blocks', 'Taped window openings'])),
    addons: [extra('stone', 'stone', 'Stone at the base', 'Ledge stone along the front.', 'Three feet of stone veneer across the front of the house.', 540000), extra('shutters', 'shutters', 'New shutters', 'A pair for each front window.', 'Sized to the window, in a color you pick.', 124000), extra('soffit', 'soffit', 'Soffit and fascia', 'Closes the roof edge in metal.', 'Vented soffit and wrapped fascia, so there is nothing left to paint.', 310000)] }),
    windows_doors: () => ({ base_cents: 0, groups: three('window_package', 'Your windows',
      pack('good', 'Good', 'Vinyl frames that never need paint.', 1140000, ['Pella 250 Series', 'Double pane glass', 'New inside trim']),
      pack('better', 'Better', 'Wood inside, protected outside.', 1680000, ['Andersen 400 Series', 'Double pane glass', 'New inside and outside trim', 'Screens for every window'], true),
      pack('best', 'Best', 'Fiberglass outside, real wood inside.', 2090000, ['Marvin Elevate', 'Double pane glass', 'New inside and outside trim', 'Screens for every window', 'Painted or stained inside'])),
    addons: [extra('front_door', 'entry', 'New front door', 'Fiberglass or steel, in your color.', 'A new door in a new frame, with weather seals and a lock.', 389000), extra('garage', 'garage', 'New garage door', 'Insulated steel with windows.', 'Door, tracks and springs, with the old one taken away.', 312000), extra('patio', 'patio', 'New patio door', 'Wide glass that slides easily.', 'A sliding door in the same finish as your windows.', 445000)] }),
    painting: () => ({ base_cents: 0, groups: three('paint_package', 'Your paint job',
      pack('good', 'Good', 'A fresh coat in the color you have.', 540000, ['Wash and scrape', 'Spot primer', 'One coat on siding', 'One coat on trim']),
      pack('better', 'Better', 'A new color with full prep.', 790000, ['Wash, scrape and sand', 'New sealant', 'Primer on bare wood', 'Two coats on siding', 'Two coats on trim'], true),
      pack('best', 'Best', 'Our most careful prep and top-line paint.', 1060000, ['Everything in Better', 'Full primer coat', 'Top-line paint', 'Doors and shutters', 'Small wood repairs'])),
    addons: [extra('deck', 'deck', 'Stain the deck', 'Cleaned, sanded and stained.', 'Two coats of stain on boards, rails and steps.', 168000), extra('garage_floor', 'garage_floor', 'Garage floor coating', 'Tough, bright and easy to sweep.', 'The concrete is ground, patched and coated.', 235000), extra('front_door', 'front_door', 'Front door in a new color', 'Small change, big welcome.', 'Sanded smooth and sprayed or brushed in two coats.', 38000)] }),
    kitchen: () => ({ base_cents: 0, groups: three('kitchen_package', 'Your kitchen',
      pack('good', 'Good', 'New surfaces in the layout you have.', 2890000, ['Shaker cabinets', 'Formica counters', 'Subway tile', 'New sink and faucet']),
      pack('better', 'Better', 'An island and stone counters.', 4460000, ['Shaker cabinets', 'MSI quartz counters', 'Tile to the ceiling', 'Island with seating', 'New lighting'], true),
      pack('best', 'Best', 'Natural stone and more storage.', 6120000, ['Cabinets to the ceiling', 'MSI marble counters', 'Handmade-look tile', 'Large island', 'New lighting and outlets'])),
    addons: [extra('lights', 'under_lights', 'Lights under the cabinets', 'No more working in your own shadow.', 'Slim lights with a dimmer, wired in.', 98000), extra('pantry', 'pantry', 'Pull-out pantry', 'See everything at once.', 'A tall cabinet with shelves that slide out to you.', 164000), extra('floor', 'floor', 'New floor', 'Runs under everything.', 'Waterproof plank, laid before the cabinets go in.', 372000)] }),
    bath: () => ({ base_cents: 0, groups: three('bath_package', 'Your bathroom',
      pack('good', 'Good', 'A new tub and shower in the same place.', 1540000, ['Kohler Archer tub', 'Subway tile to the ceiling', 'New vanity', 'New fixtures']),
      pack('better', 'Better', 'A walk-in shower with clear glass.', 2280000, ['Walk-in shower and bench', 'Full waterproofing', 'Hexagon tile floor', 'Double vanity', 'New lighting'], true),
      pack('best', 'Best', 'A tub of its own under the window.', 2960000, ['Freestanding tub', 'Full waterproofing', 'Marble tile', 'Double vanity', 'New lighting and fan'])),
    addons: [extra('heat', 'heat', 'Heated floor', 'Warm tile on cold mornings.', 'A thin heating mat under the tile, on its own timer.', 142000), extra('niche', 'niche', 'Shower niche', 'A shelf built into the wall.', 'Waterproofed and tiled to match.', 42000), extra('fan', 'fan', 'Quiet fan', 'Takes the steam out.', 'Vented outdoors, with a timer.', 61000)] })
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
