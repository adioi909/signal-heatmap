/* Canvas drawing for the heat layer, dBm value labels, sample dots and the source locator.
   Points come in already projected to canvas pixels: [{ x, y, v, n }]. */
(function (root) {
  'use strict';
  var C = root.SHCore;
  var off = null;
  function drawHeat(ctx, pts, o) {
    if (!pts.length) return;
    var step = o.step || 6, f = C.idwGrid(pts, o.w, o.h, step, o.power || 2, o.radius);
    if (!off) off = document.createElement('canvas');
    off.width = f.cols; off.height = f.rows;
    var octx = off.getContext('2d'), img = octx.createImageData(f.cols, f.rows), d = img.data;
    for (var i = 0; i < f.val.length; i++) {
      var a = f.alpha[i];
      if (a <= 0) { d[i * 4 + 3] = 0; continue; }
      var c = C.colorFor(f.val[i]);
      d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2];
      d[i * 4 + 3] = Math.round(255 * Math.min(1, a * 1.6));   // soft edge, solid core
    }
    octx.putImageData(img, 0, 0);
    ctx.save();
    ctx.globalAlpha = o.opacity == null ? 0.65 : o.opacity;
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(off, 0, 0, f.cols * step, f.rows * step);
    ctx.restore();
  }
  function drawDots(ctx, pts) {
    ctx.save(); ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.lineWidth = 1;
    pts.forEach(function (p) { ctx.beginPath(); ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); });
    ctx.restore();
  }
  // Print the measured value at each point; skips labels that would overlap (min spacing in px).
  function drawLabels(ctx, pts, o) {
    o = o || {};
    var size = o.size || 13, gap = o.gap || size * 2.4, placed = [];
    ctx.save();
    ctx.font = '700 ' + size + 'px system-ui, Roboto, Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(3, size / 3.5);
    var order = pts.slice().sort(function (a, b) { return b.v - a.v; });  // strongest wins a contested spot
    order.forEach(function (p) {
      if (p.x < -20 || p.y < -20 || p.x > o.w + 20 || p.y > o.h + 20) return;
      for (var i = 0; i < placed.length; i++) if (Math.abs(placed[i].x - p.x) < gap && Math.abs(placed[i].y - p.y) < size * 1.3) return;
      placed.push(p);
      var txt = String(Math.round(p.v)), c = C.colorFor(p.v);
      if (p.v <= C.MISSING_DBM) txt = '—';
      ctx.strokeStyle = 'rgba(0,0,0,0.9)'; ctx.strokeText(txt, p.x, p.y);
      ctx.fillStyle = 'rgb(' + Math.min(255, c[0] + 60) + ',' + Math.min(255, c[1] + 60) + ',' + Math.min(255, c[2] + 60) + ')';
      ctx.fillText(txt, p.x, p.y);
    });
    ctx.restore();
    return placed.length;
  }
  function drawLocator(ctx, p, radiusPx, label) {
    ctx.save();
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.5; ctx.setLineDash([6, 5]);
    ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(10, radiusPx), 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]); ctx.strokeStyle = '#ff2bd6'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(p.x - 12, p.y); ctx.lineTo(p.x + 12, p.y); ctx.moveTo(p.x, p.y - 12); ctx.lineTo(p.x, p.y + 12); ctx.stroke();
    ctx.font = '700 13px system-ui, Roboto, Arial, sans-serif'; ctx.textAlign = 'left'; ctx.lineWidth = 4; ctx.strokeStyle = '#000';
    ctx.strokeText(label, p.x + 14, p.y - 14); ctx.fillStyle = '#ff9cf0'; ctx.fillText(label, p.x + 14, p.y - 14);
    ctx.restore();
  }
  function legendGradient() {
    var stops = C.STOPS, lo = stops[0][0], hi = stops[stops.length - 1][0];
    return 'linear-gradient(90deg,' + stops.map(function (s) { return 'rgb(' + s[1].join(',') + ') ' + ((s[0] - lo) / (hi - lo) * 100).toFixed(1) + '%'; }).join(',') + ')';
  }
  root.SHHeat = { drawHeat: drawHeat, drawDots: drawDots, drawLabels: drawLabels, drawLocator: drawLocator, legendGradient: legendGradient };
})(typeof self !== 'undefined' ? self : this);
