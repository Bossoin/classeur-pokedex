// Transforme l'illustration officielle d'un Pokémon en dessin noir & blanc (trait)
// Source des illustrations : PokeAPI sprites (GitHub, CORS ouvert)
(function () {
  const ART = n => `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/${n}.png`;
  const cache = new Map();
  // File d'attente pour ne pas lancer 1000 téléchargements d'un coup
  const MAX = 6; let active = 0; const queue = [];
  function schedule(fn) { return new Promise((res, rej) => { queue.push({ fn, res, rej }); pump(); }); }
  function pump() {
    while (active < MAX && queue.length) {
      const { fn, res, rej } = queue.shift(); active++;
      fn().then(res, rej).finally(() => { active--; pump(); });
    }
  }
  function loadImg(src) {
    return new Promise((res, rej) => {
      const i = new Image(); i.crossOrigin = 'anonymous';
      i.onload = () => res(i); i.onerror = () => rej(new Error('image ' + src)); i.src = src;
    });
  }
  function render(img, size, style) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, size, size);
    const src = ctx.getImageData(0, 0, size, size), d = src.data;
    const N = size * size, A = new Float32Array(N), L = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = d[i * 4 + 3] / 255;
      const lum = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
      A[i] = a; L[i] = lum * a + 255 * (1 - a); // composé sur fond blanc
    }
    const out = ctx.createImageData(size, size), o = out.data;
    if (style === 'gray') {
      for (let i = 0; i < N; i++) {
        let v = L[i]; v = Math.max(0, Math.min(255, (v - 128) * 1.25 + 140));
        o[i * 4] = o[i * 4 + 1] = o[i * 4 + 2] = v; o[i * 4 + 3] = 255;
      }
    } else {
      // léger flou 3x3 pour limiter le bruit
      const B = Float32Array.from(L);
      for (let y = 1; y < size - 1; y++) for (let x = 1; x < size - 1; x++) {
        let s = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += L[(y + dy) * size + x + dx];
        B[y * size + x] = s / 9;
      }
      const r = Math.max(1, Math.round(size / 160)); // épaisseur du contour extérieur
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const i = y * size + x; let ink = 0;
        if (y > 0 && y < size - 1 && x > 0 && x < size - 1) {
          const gx = -B[i - size - 1] - 2 * B[i - 1] - B[i + size - 1] + B[i - size + 1] + 2 * B[i + 1] + B[i + size + 1];
          const gy = -B[i - size - 1] - 2 * B[i - size] - B[i - size + 1] + B[i + size - 1] + 2 * B[i + size] + B[i + size + 1];
          const g = Math.sqrt(gx * gx + gy * gy);
          ink = Math.max(0, Math.min(1, (g - 70) / 90));
        }
        // contour de la silhouette (transition transparent / opaque)
        if (A[i] > 0.5) {
          outer: for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= size || yy >= size || A[yy * size + xx] < 0.5) { ink = 1; break outer; }
          }
        }
        const v = 255 * (1 - ink);
        o[i * 4] = o[i * 4 + 1] = o[i * 4 + 2] = v; o[i * 4 + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);
    return c.toDataURL('image/png');
  }
  window.LineArt = {
    artUrl: ART,
    get(n, size = 320, style = 'line') {
      const key = `${n}|${size}|${style}`;
      if (!cache.has(key)) {
        const p = schedule(() => loadImg(ART(n)).then(img => render(img, size, style)));
        p.catch(() => cache.delete(key));
        cache.set(key, p);
      }
      return cache.get(key);
    }
  };
})();
