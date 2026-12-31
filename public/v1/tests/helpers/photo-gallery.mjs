// The one gallery (libraries/view-kinds/photo-gallery.js) in a stub page: its files in order, and what a test reads from
// it. Without AppSlots its header is a plain row whose buttons carry the same data-slot-item as the slot's.
export const GALLERY_FILES = ['view-kinds.js', 'photo-actions.js', 'photos.js', 'photo-gallery.js'].map((file) => `/libraries/view-kinds/${file}`);
export const TILE = '.vkg .vkp-photo';
export async function addGallery(page){ for (const url of GALLERY_FILES) await page.addScriptTag({ url }); }
/** The ids of the tiles as they are read: from the top, then from the left. */
export const tileIds = (page, within = '.vkg') => page.evaluate((root) => [...document.querySelectorAll(`${root} .vkp-photo:not(.leaving)`)].map((node) => ({ id: node.dataset.photo, box: node.getBoundingClientRect() })).sort((a, b) => Math.round(a.box.top - b.box.top) || a.box.left - b.box.left).map((tile) => tile.id), within);
export const header = (page) => page.evaluate(() => document.querySelector('.vkg .vkg-name')?.innerText.trim().replace(/\s+/g, ' ') || '');
