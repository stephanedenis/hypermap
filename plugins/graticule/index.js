// Plugin externe HyperMap — graticule (méridiens / parallèles) dessinée sur l'overlay 2D.
// Démonstration de l'API overlays : chaque sommet de la grille est projeté avec frame.project(),
// donc la grille épouse le relief et l'exagération en cours.

/** @type {import('../../src/plugin-api').HypermapPlugin} */
export default {
  id: 'graticule',
  name: 'Graticule',
  version: '1.0.0',
  description: 'Grille de parallèles et méridiens projetée sur le relief, avec coordonnées en degrés.',
  activate(api) {
    api.controls.add({
      id: 'graticule-enabled', label: 'Afficher la graticule', type: 'toggle', order: 1,
      hint: 'Méridiens et parallèles épousant le relief',
      get: () => api.state.get('graticule') ?? false, set: (v) => api.state.set('graticule', v),
    });
    api.controls.add({
      id: 'graticule-step', label: 'Pas de la grille', type: 'select', order: 2,
      options: [{ value: '0.5', label: '0,5°' }, { value: '1', label: '1°' }, { value: '2', label: '2°' }, { value: '5', label: '5°' }],
      get: () => String(api.state.get('graticuleStep') ?? 1), set: (v) => api.state.set('graticuleStep', Number(v)),
    });
    api.overlays.register({
      id: 'graticule-lines', title: 'Graticule', zIndex: -5,
      draw(ctx, frame) {
        if (frame.state.graticule !== true) return;
        const step = Number(frame.state.graticuleStep ?? 1);
        const d = frame.domain;
        const lonStart = Math.ceil(d.west / step) * step, lonEnd = Math.floor(d.east / step) * step;
        const latStart = Math.ceil(d.south / step) * step, latEnd = Math.floor(d.north / step) * step;
        const totalLines = ((lonEnd - lonStart) / step + 1) + ((latEnd - latStart) / step + 1);
        if (totalLines > 160) return; // sécurité : pas de grille illisible
        ctx.save();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(255,255,255,0.30)';
        ctx.setLineDash([4, 5]);
        const drawPolyline = (points, major) => {
          let started = false;
          ctx.beginPath();
          for (const [lon, lat] of points) {
            const p = frame.project(lon, lat, 0);
            if (!p.visible) { started = false; continue; }
            if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
          }
          ctx.strokeStyle = major ? 'rgba(255,255,255,0.42)' : 'rgba(255,255,255,0.26)';
          ctx.stroke();
        };
        for (let lon = lonStart; lon <= lonEnd + 1e-9; lon += step) {
          const pts = [];
          const n = 80;
          for (let i = 0; i <= n; i++) pts.push([lon, d.south + ((d.north - d.south) * i) / n]);
          drawPolyline(pts, Math.abs(lon % 5) < 1e-6);
          const p = frame.project(lon, d.north, 0);
          if (p.visible && p.x > 340 && p.x < frame.width - 20 && p.y > 70) {
            ctx.setLineDash([]);
            ctx.font = '600 10px "Inter", "Segoe UI", sans-serif';
            ctx.fillStyle = 'rgba(10,16,22,0.75)';
            ctx.fillText(`${Math.abs(lon)}°${lon < 0 ? 'O' : 'E'}`, p.x + 4, p.y + 13);
            ctx.fillStyle = 'rgba(255,255,255,0.92)';
            ctx.fillText(`${Math.abs(lon)}°${lon < 0 ? 'O' : 'E'}`, p.x + 3, p.y + 12);
            ctx.setLineDash([4, 5]);
          }
        }
        for (let lat = latStart; lat <= latEnd + 1e-9; lat += step) {
          const pts = [];
          const n = 100;
          for (let i = 0; i <= n; i++) pts.push([d.west + ((d.east - d.west) * i) / n, lat]);
          drawPolyline(pts, Math.abs(lat % 5) < 1e-6);
          const p = frame.project(d.east, lat, 0);
          if (p.visible && p.x > 360 && p.x < frame.width - 30 && p.y > 84 && p.y < frame.height - 50) {
            const label = `${lat}°N`;
            ctx.setLineDash([]);
            ctx.font = '600 10px "Inter", "Segoe UI", sans-serif';
            ctx.textAlign = 'right';
            ctx.fillStyle = 'rgba(10,16,22,0.75)';
            ctx.fillText(label, p.x - 5, p.y - 5);
            ctx.fillStyle = 'rgba(255,255,255,0.92)';
            ctx.fillText(label, p.x - 6, p.y - 6);
            ctx.textAlign = 'left';
            ctx.setLineDash([4, 5]);
          }
        }
        ctx.restore();
      },
    });
  },
};
