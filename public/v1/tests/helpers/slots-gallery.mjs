/** A slot's drawn items in order, inside its group wrappers too (legacy.group_wrappers). */
export const itemIds = (page, slotId) => page.evaluate((id) => { const slot = document.querySelector(`app-slot[data-slot="${id}"]`); return [...slot.querySelectorAll('[data-fm-slot-item]')].filter((el) => !el.hidden && el.closest('app-slot') === slot).map((el) => el.dataset.fmSlotItem); }, slotId);
