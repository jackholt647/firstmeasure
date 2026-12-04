/*
 * window.PlatformLogoColors: a brand's primary and secondary color read from its logo, the way the onboarding
 * wizard's branding page reads them (libraries/apps/onboarding/wizard.js, extractColors), so an organization the
 * Signup Suite launches with a logo gets the colors a real signup with that logo would.
 *
 *   PlatformLogoColors.read(imgEl)    -> Promise<{ primary, secondary } | null>  (a drawn, same-origin or blob image)
 *   PlatformLogoColors.fromFile(file) -> Promise<{ primary, secondary } | null>
 *
 * Null when the pixels cannot be read (a cross-origin image taints the canvas) or the logo has no opaque pixels.
 */
(function (root) {
  'use strict';
  function read(imgEl){
    return new Promise((resolve) => {
      try {
        const canvas = document.createElement('canvas');
        const size = 64;
        canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(imgEl, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;

        /* Each bucket keeps the sum of its pixels, so the color it gives is the logo's own, not the bucket's corner. */
        const buckets = {};
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i+1], b = data[i+2], a = data[i+3];
          if (a < 128) continue;
          const key = `${Math.round(r/16)},${Math.round(g/16)},${Math.round(b/16)}`;
          const bucket = buckets[key] || (buckets[key] = { n: 0, r: 0, g: 0, b: 0 });
          bucket.n++; bucket.r += r; bucket.g += g; bucket.b += b;
        }
        const sorted = Object.values(buckets)
          .sort((a, b) => b.n - a.n)
          .map(bk => ({ n: bk.n, rgb: [Math.round(bk.r/bk.n), Math.round(bk.g/bk.n), Math.round(bk.b/bk.n)] }));
        if (sorted.length === 0) { resolve(null); return; }

        const toHex = (rgb) => '#' + rgb.map(v => Math.max(0, Math.min(255, v)).toString(16).padStart(2,'0')).join('').toUpperCase();
        const colorDist = (a, b) => Math.sqrt((a[0]-b[0])**2 + (a[1]-b[1])**2 + (a[2]-b[2])**2);
        const isNearWhite = (rgb) => rgb[0] > 230 && rgb[1] > 230 && rgb[2] > 230;
        const isNearBlack = (rgb) => rgb[0] < 25 && rgb[1] < 25 && rgb[2] < 25;
        const chroma = (rgb) => Math.max(...rgb) - Math.min(...rgb);
        const lum = (rgb) => 0.299*rgb[0] + 0.587*rgb[1] + 0.114*rgb[2];

        /* The primary is the logo's most used vivid color when it has a real share of the logo: a green mark beside
           dark lettering makes the brand green, not near-black. Otherwise the most used color that is not white or black. */
        const inked = sorted.filter(c => !isNearWhite(c.rgb)).reduce((sum, c) => sum + c.n, 0);
        const vivid = sorted.find(c => chroma(c.rgb) >= 64 && lum(c.rgb) >= 40 && !isNearWhite(c.rgb) && c.n >= inked * 0.04);
        let primaryRGB = vivid ? vivid.rgb : sorted[0].rgb;
        if (!vivid) {
          for (let i = 0; i < sorted.length; i++){
            const rgb = sorted[i].rgb;
            if (!isNearWhite(rgb) && !isNearBlack(rgb)) { primaryRGB = rgb; break; }
          }
        }

        const MIN_DIST = 80;
        let secondaryRGB = null;
        for (let i = 0; i < sorted.length; i++){
          const rgb = sorted[i].rgb;
          if (colorDist(rgb, primaryRGB) > MIN_DIST) { secondaryRGB = rgb; break; }
        }

        if (!secondaryRGB) {
          secondaryRGB = [85, 85, 85];
        }

        if (isNearWhite(secondaryRGB)) {
          let darkAlt = null;
          for (let i = 0; i < sorted.length; i++){
            const rgb = sorted[i].rgb;
            if (lum(rgb) < 80 && colorDist(rgb, primaryRGB) > MIN_DIST) {
              darkAlt = rgb; break;
            }
          }
          if (darkAlt) secondaryRGB = darkAlt;
        }
        if (isNearWhite(primaryRGB)) {
          let darkAlt = null;
          for (let i = 0; i < sorted.length; i++){
            const rgb = sorted[i].rgb;
            if (lum(rgb) < 80 && colorDist(rgb, secondaryRGB) > MIN_DIST) {
              darkAlt = rgb; break;
            }
          }
          if (darkAlt) primaryRGB = darkAlt;
        }

        /* Final guard: never output near-white — fall back to dark gray */
        if (isNearWhite(primaryRGB)) primaryRGB = [68, 68, 68];
        if (isNearWhite(secondaryRGB)) secondaryRGB = [68, 68, 68];

        resolve({ primary: toHex(primaryRGB), secondary: toHex(secondaryRGB) });
      } catch(e){
        resolve(null);
      }
    });
  }

  function fromFile(file) {
    return new Promise((resolve) => {
      if (!file) { resolve(null); return; }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { read(img).then((colors) => { URL.revokeObjectURL(url); resolve(colors); }); };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  }

  root.PlatformLogoColors = { read, fromFile };
})(window);
