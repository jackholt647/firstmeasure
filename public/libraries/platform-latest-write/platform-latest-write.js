/* libraries/platform-latest-write/platform-latest-write.js
 * One way to save a control the person can flip faster than the server answers: a checkbox, a switch, a rating
 * (GP-249). The screen shows the person's choice at once; this saves it.
 *
 * - Saves of one key (an item, a setting) go out one at a time, in order, so the server never takes them out of order.
 * - What is sent is what the person wants now, not every click: a change made while a save is out waits for it and
 *   is sent next, and flips that end where the server already is send nothing more.
 * - An answer to a save the person has since changed is never shown: `saved` is called only with the answer to the
 *   newest choice, once nothing is waiting.
 * - `failed` is called only when the newest choice could not be saved, with the fields as the server last had them,
 *   so the screen goes back to what is saved (not to the click before).
 * - While a key is saving, `pending(key)` is the person's choice: lay it over data read from the server in
 *   the meantime (a reload, a realtime refresh) so the screen does not flick back.
 *
 *   const writer = PlatformLatestWrite.create({
 *     send: (key, patch, context) => api.updateItem(key, patch),       // the fields that differ from the server
 *     saved: (key, result, context) => { ...apply result, repaint },
 *     failed: (key, error, restore, context) => { ...apply restore, repaint, say why },
 *   });
 *   writer.set(item.id, { completed: true }, { base: { completed: item.completed } });
 *
 * `base` is what the server has for those fields before this change; it is read only when the key is not already
 * saving. `context` (optional) is passed to send/saved/failed: the newest one given for the key. `set` returns a
 * promise that settles when the key is idle again; it never rejects ({ ok, result, error }).
 */
(function(root){
  if (root.PlatformLatestWrite) return;
  const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
  const changes = (entry) => {
    const patch = {};
    let any = false;
    Object.keys(entry.desired).forEach((field) => {
      if (!same(entry.desired[field], entry.confirmed[field])) { patch[field] = entry.desired[field]; any = true; }
    });
    return any ? patch : null;
  };

  function create(options = {}){
    if (typeof options.send !== 'function') throw new Error('PlatformLatestWrite needs a send function.');
    const entries = new Map();

    const run = async (key, entry) => {
      let last = null;
      for (;;) {
        const patch = changes(entry);
        if (!patch) break;
        try {
          const result = await options.send(key, { ...patch }, entry.context);
          Object.assign(entry.confirmed, patch);
          last = { ok: true, result };
        } catch (error) {
          const now = changes(entry);
          // Nothing newer was asked for: this was the person's newest choice and it failed.
          if (now && same(now, patch)) { last = { ok: false, error }; break; }
          // They changed their mind while it was out: send what they want now (or nothing, if the server has it).
          last = null;
        }
      }
      entries.delete(key);
      const outcome = last || { ok: true, result: undefined };
      try {
        if (last?.ok) options.saved?.(key, last.result, entry.context);
        else if (last) {
          const restore = {};
          Object.keys(entry.desired).forEach((field) => { restore[field] = entry.confirmed[field]; });
          options.failed?.(key, last.error, restore, entry.context);
        }
      } finally {
        entry.waiters.forEach((resolve) => resolve(outcome));
      }
      return outcome;
    };

    return {
      set(key, patch = {}, setOptions = {}){
        key = String(key);
        const base = setOptions.base || {};
        let entry = entries.get(key);
        if (!entry) entries.set(key, entry = { confirmed: {}, desired: {}, waiters: [], context: undefined, running: false });
        Object.keys(patch).forEach((field) => {
          if (!(field in entry.confirmed)) entry.confirmed[field] = field in base ? base[field] : undefined;
          entry.desired[field] = patch[field];
        });
        if ('context' in setOptions) entry.context = setOptions.context;
        const settled = new Promise((resolve) => entry.waiters.push(resolve));
        if (!entry.running) {
          entry.running = true;
          // A microtask later, so flips made in the same tick go out as one save.
          Promise.resolve().then(() => run(key, entry));
        }
        return settled;
      },
      // What the person chose for the fields this key is still saving, or null when it is idle.
      pending(key){
        const entry = entries.get(String(key));
        return entry ? { ...entry.desired } : null;
      },
      busy(key){ return entries.has(String(key)); },
      // Resolves when every key is idle (tests, and closing a window that should finish its saves).
      idle(){ return Promise.all([...entries.keys()].map((key) => new Promise((resolve) => entries.get(key)?.waiters.push(resolve) ?? resolve()))); }
    };
  }

  root.PlatformLatestWrite = { create };
})(typeof window !== 'undefined' ? window : globalThis);
