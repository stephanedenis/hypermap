// Plugin externe HyperMap — mini-carte de situation.
// Construit une image hypsométrique basse résolution en appelant api.terrain.heightAtUv(),
// puis la dessine dans le coin inférieur gauche avec la position de la caméra.

/** @type {import('../../src/plugin-api').HypermapPlugin} */
export default {
  id: 'minimap',
  name: 'Mini-carte de situation',
  version: '1.0.0',
  description: 'Mini-carte hypsométrique avec repère de la caméra et cône de visée.',
  activate(api) {
    const GW = 96, GH = 56;
    let pixels = null; // ImageData construit paresseusement
    const palette = (h) => {
      const t = Math.max(0, Math.min(1, h / 1400));
      // vert vallée → ocre → brun → blanc
      const stops = [[40, 74, 52], [92, 112, 62], [166, 142, 82], [150, 112, 86], [214, 208, 200]];
      const f = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(f)), k = f - i;
      return [stops[i][0] + (stops[i + 1][0] - stops[i][0]) * k, stops[i][1] + (stops[i + 1][1] - stops[i][1]) * k, stops[i][2] + (stops[i + 1][2] - stops[i][2]) * k];
    };
    const water = (h) => h < 2.5;

    api.controls.add({
      id: 'minimap-enabled', label: 'Afficher la mini-carte', type: 'toggle', order: 1,
      get: () => api.state.get('minimap') ?? true, set: (v) => api.state.set('minimap', v),
    });
    api.controls.add({
      id: 'minimap-hint', label: 'Plugins externes', type: 'note', order: 2,
      text: "Soleil, graticule et mini-carte sont chargés depuis le dossier plugins/ sans recompilation.",
    });

    api.overlays.register({
      id: 'minimap', title: 'Mini-carte', zIndex: 100,
      draw(ctx, frame) {
        if (frame.state.minimap === false) return;
        const W = frame.width, H = frame.height;
        const mapW = 228, mapH = Math.round(mapW * (frame.domain.heightKm / frame.domain.widthKm));
        const x0 = W - mapW - 26, y0 = H - mapH - 112;
        if (x0 < 372) return;
        if (W < 900 || H < 600) return;
        if (!pixels) {
          const img = ctx.createImageData(GW, GH);
          for (let j = 0; j < GH; j++) {
            for (let i = 0; i < GW; i++) {
              // ImageData : ligne 0 en haut = nord ; v=0 au sud.
              const u = (i + 0.5) / GW, v = 1 - (j + 0.5) / GH;
              const h = frame.heightAtUv(u, v);
              let c;
              if (water(h)) c = [38, 88, 124];
              else {
                c = palette(h);
                const hx = frame.heightAtUv(Math.min(1, u + 0.5 / GW), v) - frame.heightAtUv(Math.max(0, u - 0.5 / GW), v);
                const shade = 1 + Math.max(-0.35, Math.min(0.35, -hx * 0.012));
                c = c.map((ch) => Math.max(0, Math.min(255, ch * shade)));
              }
              const o = (j * GW + i) * 4;
              img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255;
            }
          }
          pixels = img;
        }
        // Halo / cadre
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.55)';
        ctx.shadowBlur = 18;
        ctx.fillStyle = 'rgba(7, 14, 20, 0.82)';
        ctx.beginPath();
        ctx.roundRect(x0 - 8, y0 - 26, mapW + 16, mapH + 44, 12);
        ctx.fill();
        ctx.restore();
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x0 - 8, y0 - 26, mapW + 16, mapH + 44, 12);
        ctx.clip();
        // Mini-carte dessinée via un canvas hors écran pour un rendu lissé.
        if (!this._canvas) {
          this._canvas = document.createElement('canvas');
          this._canvas.width = GW; this._canvas.height = GH;
        }
        const off = this._canvas.getContext('2d');
        off.putImageData(pixels, 0, 0);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(this._canvas, x0, y0, mapW, mapH);
        // Cadre de l'emprise
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0 + 0.5, y0 + 0.5, mapW - 1, mapH - 1);
        // Caméra : position de la cible + cône de visée.
        const s = frame.camera.get();
        const d = frame.domain;
        const cx = x0 + ((s.lon - d.west) / (d.east - d.west)) * mapW;
        const cy = y0 + (1 - (s.lat - d.south) / (d.north - d.south)) * mapH;
        const span = Math.min(d.east - d.west, d.north - d.south);
        const kmPerMapPx = d.widthKm / mapW;
        const fovH = Math.atan(Math.tan((frame.pose.fovY * Math.PI) / 360) * frame.pose.aspect) * 2;
        const halfAngle = fovH / 2;
        const yawRad = (s.yaw * Math.PI) / 180;
        // Direction dans le repère de la mini-carte : nord vers le haut, yaw=0 → vers le haut.
        const dirAngle = Math.atan2(Math.sin(yawRad) * (d.widthKm / mapW), Math.cos(yawRad) * (d.heightKm / mapH)) - Math.PI / 2;
        const rangeKm = Math.min(Math.max(s.distanceKm * 1.15, 25), d.widthKm * 0.45);
        const rangePx = rangeKm / kmPerMapPx;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, rangePx, dirAngle - halfAngle, dirAngle + halfAngle);
        ctx.closePath();
        ctx.fillStyle = 'rgba(255, 157, 60, 0.20)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 170, 80, 0.9)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, 3.8, 0, Math.PI * 2);
        ctx.fillStyle = '#ff9d3c';
        ctx.fill();
        ctx.strokeStyle = 'rgba(8,14,20,0.9)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
        ctx.font = '700 10px "Inter", "Segoe UI", sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.86)';
        ctx.textBaseline = 'middle';
        ctx.fillText('SITUATION', x0, y0 - 12);
        ctx.font = '500 9.5px "Inter", "Segoe UI", sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.textAlign = 'right';
        ctx.fillText('plugin:minimap', x0 + mapW, y0 - 12);
        ctx.textAlign = 'left';
      },
    });
    api.log('mini-carte prête');
  },
};
