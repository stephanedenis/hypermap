// Plugin externe HyperMap — God's Eye View (adaptation des couches clés de gods-eye-view, MIT).
// Données live via le proxy local /api/gev/* (cache) ; infrastructures embarquées avec leurs licences.
import * as sat from './vendor/satellite.es.js';

const TAU = Math.PI * 2;
const FONT = '"Inter", "Segoe UI", system-ui, sans-serif';

function midpointGeometry(geom) {
  if (!geom) return null;
  if (geom.type === 'Point') return { lon: geom.coordinates[0], lat: geom.coordinates[1] };
  if (geom.type === 'Polygon' && geom.coordinates?.[0]?.length) {
    let x = 0, y = 0; const ring = geom.coordinates[0];
    for (const p of ring) { x += p[0]; y += p[1]; }
    return { lon: x / ring.length, lat: y / ring.length };
  }
  if (geom.type === 'MultiPolygon' && geom.coordinates?.[0]?.[0]?.length) {
    let x = 0, y = 0; const ring = geom.coordinates[0][0];
    for (const p of ring) { x += p[0]; y += p[1]; }
    return { lon: x / ring.length, lat: y / ring.length };
  }
  if (geom.type === 'LineString' && geom.coordinates?.length) {
    const p = geom.coordinates[Math.floor(geom.coordinates.length / 2)];
    return { lon: p[0], lat: p[1] };
  }
  if (geom.type === 'MultiLineString' && geom.coordinates?.[0]?.length) {
    const p = geom.coordinates[0][Math.floor(geom.coordinates[0].length / 2)];
    return { lon: p[0], lat: p[1] };
  }
  return null;
}
function geometryBBox(geom) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const visit = (c) => {
    if (typeof c[0] === 'number') { if (c[0] < w) w = c[0]; if (c[0] > e) e = c[0]; if (c[1] < s) s = c[1]; if (c[1] > n) n = c[1]; }
    else for (const x of c) visit(x);
  };
  visit(geom.coordinates);
  return [w, s, e, n];
}
function inBox(lon, lat, b, pad = 0) {
  return lon >= b[0] - pad && lon <= b[2] + pad && lat >= b[1] - pad && lat <= b[3] + pad;
}
function boxIntersects(a, b) { return !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]); }

export default {
  id: 'gods-eye-view',
  name: "God's Eye View",
  version: '1.0.0',
  description: 'Vols en direct, vols militaires, séismes, satellites, feux actifs et infrastructures (centres de données, barrages, câbles sous-marins) — portage des couches clés de God’s Eye View.',
  activate(api) {
    let flights = [], military = [], quakes = [], satellites = [], fires = [];
    let datacenters = null, dams = null, cables = null;
    let satrecs = [];
    let satPositions = [];
    let lastSatPropagate = 0;
    const fetchAt = { flights: 0, mil: 0, quakes: 0, sats: 0, fires: 0, infra: 0 };
    const loading = { flights: false, mil: false, quakes: false, sats: false, fires: false, dc: false, dams: false, cables: false };
    const errors = {};
    let satrecVersion = 0;

    const toggle = (id, label, order, hint, key) => api.controls.add({
      id, label, type: 'toggle', order, hint,
      get: () => api.state.get(key) === true,
      set: (v) => api.state.set(key, v === true),
    });
    toggle('gev-flights', 'Vols en direct (adsb.lol)', 1, 'Avions ADS-B autour de la vue (rafraîchissement ~15 s, cache local, ODbL)', 'gevFlights');
    toggle('gev-military', 'Vols militaires (adsb.lol)', 2, 'Appareils militaires ADS-B (filtrage sur la vue, ODbL)', 'gevMilitary');
    toggle('gev-quakes', 'Séismes des dernières 24 h (USGS)', 3, 'Séismes mondiaux des 24 dernières heures (USGS, domaine public)', 'gevQuakes');
    toggle('gev-satellites', 'Satellites (CelesTrak / SGP4)', 4, 'Catalogue actif CelesTrak propagé par SGP4 (satellite.js, MIT) ; limite 900 objets', 'gevSatellites');
    toggle('gev-fires', 'Feux actifs (NASA FIRMS)', 5, 'Détections VIIRS 24 h dans l’emprise ; nécessite la variable d’environnement FIRMS_MAP_KEY', 'gevFires');
    toggle('gev-datacenters', 'Centres de données (OSM)', 6, '4 351 centres de données OpenStreetMap (ODbL 1.0)', 'gevDatacenters');
    toggle('gev-dams', 'Barrages (OSM / OpenInfraMap)', 7, '704 barrages OpenStreetMap / OpenInfraMap (ODbL 1.0)', 'gevDams');
    toggle('gev-cables', 'Câbles sous-marins (TeleGeography)', 8, 'Câbles et points de débarquement TeleGeography — CC BY-NC-SA 3.0, usage NON COMMERCIAL', 'gevCables');
    api.controls.add({
      id: 'gev-credits', label: 'Licences et fonctionnalités', type: 'buttons', order: 20,
      hint: 'Registre complet des sources, licences et fonctionnalités de God’s Eye View',
      buttons: [{ id: 'gev-open-licenses', label: 'Ouvrir les licences et fonctionnalités', title: 'Licences, attributions et catalogue des fonctionnalités', onClick: () => window.dispatchEvent(new CustomEvent('hypermap:open-licenses')) }],
    });
    api.controls.add({ id: 'gev-note', label: 'God’s Eye View — portage local', type: 'note', order: 21, text: 'Couches sélectionnées dans le plugin externe (proxy /api/gev, cache local cache/gev). Les données embarquées conservent leurs licences : ODbL (OSM, centres de données, barrages), CC BY-NC-SA 3.0 non commercial (TeleGeography), domaine public (USGS), courtoisie (CelesTrak, adsb.lol), NASA FIRMS (clé requise). Voir le registre des licences.' });

    const loadJsonl = async (url, keyName) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const out = [];
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const f = JSON.parse(line);
          const pt = midpointGeometry(f.geometry);
          if (!pt) continue;
          const tags = f.properties?.tags || f.properties || {};
          out.push({ lon: pt.lon, lat: pt.lat, name: tags.name || tags.operator || tags.ref || keyName, type: tags.telecom || tags.waterway || tags.man_made || f.properties?.type || '' });
        } catch { /* ligne invalide ignorée */ }
      }
      return out;
    };
    const loadCables = async () => {
      const res = await fetch('/plugins/gods-eye-view/data/cable-geo.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const features = Array.isArray(j?.features) ? j.features : [];
      const lines = [];
      for (const f of features) {
        const g = f?.geometry;
        const name = f?.properties?.name || f?.properties?.cable || 'Câble';
        let bbox = [Infinity, Infinity, -Infinity, -Infinity];
        const parts = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : [];
        for (const part of parts) {
          if (!Array.isArray(part) || part.length < 2) continue;
          const pts = part.map((p) => [p[0], p[1]]);
          let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
          for (const p of pts) { if (p[0] < w) w = p[0]; if (p[0] > e) e = p[0]; if (p[1] < s) s = p[1]; if (p[1] > n) n = p[1]; }
          lines.push({ name, pts, bbox: [w, s, e, n] });
          bbox = [Math.min(bbox[0], w), Math.min(bbox[1], s), Math.max(bbox[2], e), Math.max(bbox[3], n)];
        }
      }
      return lines;
    };
    const visibleBox = (frame) => frame.visibleBBox || [frame.domain.west, frame.domain.south, frame.domain.east, frame.domain.north];
    const fail = (key, err) => { if (errors[key] !== err.message) { errors[key] = err.message; console.warn(`[God's Eye View] ${key}: ${err.message}`); } };
    const fetchJson = async (url) => {
      const offline = navigator.onLine === false;
      const finalUrl = offline ? `${url}${url.includes('?') ? '&' : '?'}offline=1` : url;
      const res = await fetch(finalUrl);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      return data;
    };

    api.overlays.register({
      id: 'gods-eye-view-overlay', title: "God's Eye View", zIndex: 18,
      draw(ctx, frame) {
        const st = frame.state;
        const now = performance.now();
        const w = frame.width, h = frame.height;
        const box = visibleBox(frame);
        const cam = frame.camera.get();
        const dist = cam.distanceKm;

        // ── Chargements paresseux des jeux locaux ───────────────────────────
        if (st.gevDatacenters && !datacenters && !loading.dc && now - fetchAt.infra > 2000) {
          fetchAt.infra = now; loading.dc = true;
          loadJsonl('/plugins/gods-eye-view/data/datacenters.geojsonl', 'Centre de données').then((d) => { datacenters = d; }).catch((e) => fail('datacenters', e)).finally(() => { loading.dc = false; });
        }
        if (st.gevDams && !dams && !loading.dams && now - fetchAt.infra > 2000) {
          fetchAt.infra = now; loading.dams = true;
          loadJsonl('/plugins/gods-eye-view/data/dams.geojsonl', 'Barrage').then((d) => { dams = d; }).catch((e) => fail('dams', e)).finally(() => { loading.dams = false; });
        }
        if (st.gevCables && !cables && !loading.cables) {
          loading.cables = true;
          loadCables().then((c) => { cables = c; }).catch((e) => fail('cables', e)).finally(() => { loading.cables = false; });
        }

        // ── Requêtes live (throttlées, cache serveur) ──────────────────────
        if (st.gevFlights && !loading.flights && now - fetchAt.flights > 14000) {
          fetchAt.flights = now; loading.flights = true;
          const distNm = Math.max(25, Math.min(250, Math.round((dist * 1.2 + 25) / 1.852)));
          fetchJson(`/api/gev/flights?lat=${cam.lat.toFixed(2)}&lon=${cam.lon.toFixed(2)}&dist=${distNm}`)
            .then((d) => { flights = Array.isArray(d.aircraft) ? d.aircraft : []; errors.flights = null; })
            .catch((e) => fail('flights', e)).finally(() => { loading.flights = false; });
        }
        if (st.gevMilitary && !loading.mil && now - fetchAt.mil > 20000) {
          fetchAt.mil = now; loading.mil = true;
          fetchJson('/api/gev/mil').then((d) => { military = Array.isArray(d.aircraft) ? d.aircraft : []; errors.mil = null; })
            .catch((e) => fail('military', e)).finally(() => { loading.mil = false; });
        }
        if (st.gevQuakes && !loading.quakes && now - fetchAt.quakes > 300000) {
          fetchAt.quakes = now; loading.quakes = true;
          fetchJson('/api/gev/quakes').then((d) => { quakes = Array.isArray(d.quakes) ? d.quakes : []; errors.quakes = null; })
            .catch((e) => fail('quakes', e)).finally(() => { loading.quakes = false; });
        }
        if (st.gevFires && !loading.fires && now - fetchAt.fires > 300000) {
          fetchAt.fires = now; loading.fires = true;
          fetchJson('/api/gev/fires').then((d) => { fires = Array.isArray(d.fires) ? d.fires : []; errors.fires = null; })
            .catch((e) => fail('fires', e)).finally(() => { loading.fires = false; });
        }
        if (st.gevSatellites && !loading.sats && now - fetchAt.sats > 1800000) {
          fetchAt.sats = now; loading.sats = true;
          fetchJson('/api/gev/satellites').then((d) => {
            const list = Array.isArray(d.satellites) ? d.satellites : [];
            satrecs = [];
            for (const s of list) {
              try { const satrec = sat.twoline2satrec(s.l1, s.l2); if (satrec) satrecs.push({ name: s.name, norad: s.norad, satrec }); } catch { /* TLE invalide */ }
            }
            satrecVersion++; lastSatPropagate = 0; errors.sats = null;
          }).catch((e) => fail('sats', e)).finally(() => { loading.sats = false; });
        }
        if (st.gevSatellites && satrecs.length && now - lastSatPropagate > 1000) {
          lastSatPropagate = now;
          const date = new Date();
          const gmst = sat.gstime(date);
          const next = [];
          for (const s of satrecs) {
            try {
              const pv = sat.propagate(s.satrec, date);
              if (!pv?.position) continue;
              const geo = sat.eciToGeodetic(pv.position, gmst);
              const lon = sat.degreesLong(geo.longitude), lat = sat.degreesLat(geo.latitude);
              if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
              next.push({ name: s.name, norad: s.norad, lon, lat, altKm: geo.height });
            } catch { /* satellite écarté */ }
          }
          satPositions = next;
        }

        let drawn = 0;
        const label = (text, x, y, color, dy = -8) => {
          ctx.font = `650 10.5px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(6,12,18,0.82)'; ctx.strokeText(text, x, y + dy);
          ctx.fillStyle = color; ctx.fillText(text, x, y + dy);
        };

        // ── Câbles sous-marins (TeleGeography, non commercial) ─────────────
        if (st.gevCables && cables?.length) {
          ctx.save(); ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(255,105,210,0.82)';
          for (const c of cables) {
            if (!boxIntersects(c.bbox, box) || !boxIntersects(c.bbox, [frame.domain.west, frame.domain.south, frame.domain.east, frame.domain.north])) continue;
            ctx.beginPath(); let started = false;
            for (const [lon, lat] of c.pts) {
              const p = frame.project(lon, lat, 0);
              if (!p.visible) { started = false; continue; }
              if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
            }
            ctx.stroke();
          }
          ctx.restore();
        }

        // ── Centres de données (OSM ODbL) ───────────────────────────────────
        if (st.gevDatacenters && datacenters?.length) {
          let labelled = 0;
          for (const d of datacenters) {
            if (!inBox(d.lon, d.lat, box)) continue;
            const p = frame.project(d.lon, d.lat, 0);
            if (!p.visible) continue;
            ctx.fillStyle = 'rgba(0,242,255,0.9)'; ctx.strokeStyle = 'rgba(6,18,25,0.9)'; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.rect(p.x - 3.5, p.y - 3.5, 7, 7); ctx.fill(); ctx.stroke();
            if (dist < 400 && labelled < 80 && d.name) { label(String(d.name).slice(0, 28), p.x, p.y, '#b5fbff'); labelled++; }
            drawn++;
          }
        }

        // ── Barrages (OSM / OpenInfraMap ODbL) ──────────────────────────────
        if (st.gevDams && dams?.length) {
          let labelled = 0;
          for (const d of dams) {
            if (!inBox(d.lon, d.lat, box)) continue;
            const p = frame.project(d.lon, d.lat, 0);
            if (!p.visible) continue;
            ctx.fillStyle = 'rgba(64,170,255,0.95)'; ctx.strokeStyle = 'rgba(6,18,25,0.9)'; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(p.x, p.y - 5); ctx.lineTo(p.x + 5, p.y + 4); ctx.lineTo(p.x - 5, p.y + 4); ctx.closePath(); ctx.fill(); ctx.stroke();
            if (dist < 450 && labelled < 80 && d.name) { label(String(d.name).slice(0, 28), p.x, p.y, '#c4e8ff'); labelled++; }
            drawn++;
          }
        }

        // ── Séismes USGS 24 h ───────────────────────────────────────────────
        if (st.gevQuakes && quakes.length) {
          let labelled = 0;
          for (const q of quakes) {
            if (!inBox(q.lon, q.lat, box)) continue;
            const p = frame.project(q.lon, q.lat, 0);
            if (!p.visible) continue;
            const r = 3 + Math.max(0, Math.min(7, q.mag)) * 2.1;
            const col = q.mag >= 5 ? 'rgba(255,90,60,0.9)' : q.mag >= 3 ? 'rgba(255,170,60,0.9)' : 'rgba(255,230,110,0.85)';
            ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fillStyle = 'rgba(255,120,60,0.2)'; ctx.fill();
            ctx.lineWidth = 1.6; ctx.strokeStyle = col; ctx.stroke();
            if (q.mag >= 2.5 && labelled < 40) { label(`M${q.mag.toFixed(1)}`, p.x, p.y, '#ffe3b0', -r - 7); labelled++; }
            drawn++;
          }
        }

        // ── Feux actifs NASA FIRMS (clé requise) ────────────────────────────
        if (st.gevFires) {
          if (errors.fires) {
            ctx.save(); ctx.font = `600 11px ${FONT}`; ctx.fillStyle = '#ffcc80'; ctx.textAlign = 'center';
            ctx.fillText(`Feux NASA FIRMS : ${errors.fires} (définir FIRMS_MAP_KEY côté serveur)`, w / 2, 96);
            ctx.restore();
          } else if (fires.length) {
            for (const f of fires) {
              if (!inBox(f.lon, f.lat, box)) continue;
              const p = frame.project(f.lon, f.lat, 0); if (!p.visible) continue;
              ctx.beginPath(); ctx.arc(p.x, p.y, 3.2, 0, TAU); ctx.fillStyle = 'rgba(255,120,30,0.95)'; ctx.fill();
              ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,235,150,0.9)'; ctx.stroke();
              drawn++;
            }
          }
        }

        // ── Avions ADS-B (vols réguliers + militaires) ─────────────────────
        const drawAircraft = (list, fill, stroke, maxLabels) => {
          let labelled = 0;
          for (const a of list) {
            if (!inBox(a.lon, a.lat, box)) continue;
            const p = frame.project(a.lon, a.lat, a.altM ? Number(a.altM) : 0);
            if (!p.visible) continue;
            const trk = Number.isFinite(a.track) ? a.track : 0;
            const ang = (trk * Math.PI) / 180;
            const size = Math.max(4.2, Math.min(8, 1400 / Math.max(250, dist)));
            ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(ang);
            ctx.beginPath(); ctx.moveTo(0, -size * 1.25); ctx.lineTo(size * 0.82, size); ctx.lineTo(0, size * 0.45); ctx.lineTo(-size * 0.82, size); ctx.closePath();
            ctx.fillStyle = fill; ctx.fill(); ctx.lineWidth = 1.1; ctx.strokeStyle = stroke; ctx.stroke();
            ctx.restore();
            if (dist < 900 && labelled < maxLabels && a.callsign) {
              const alt = Number.isFinite(a.altM) ? ` · ${Math.round(a.altM * 3.28084 / 100) * 100} ft` : '';
              label(`${a.callsign}${alt}`, p.x, p.y, fill, -size - 9);
              labelled++;
            }
            drawn++;
          }
        };
        if (st.gevFlights && flights.length) drawAircraft(flights, '#8cecff', 'rgba(6,18,25,0.9)', 90);
        if (st.gevMilitary && military.length) drawAircraft(military, '#ffb347', 'rgba(24,12,4,0.9)', 60);

        // ── Satellites (SGP4) ───────────────────────────────────────────────
        if (st.gevSatellites && satPositions.length) {
          let labelled = 0;
          const palette = ['#ffffff', '#9be7ff', '#ffd166', '#c5a3ff', '#8ef0b0'];
          for (let i = 0; i < satPositions.length; i++) {
            const s = satPositions[i];
            if (!inBox(s.lon, s.lat, box, 2)) continue;
            const p = frame.project(s.lon, s.lat, Math.max(0, s.altKm) * 1000);
            if (!p.visible) continue;
            ctx.beginPath(); ctx.arc(p.x, p.y, 2.2, 0, TAU); ctx.fillStyle = palette[i % palette.length]; ctx.fill();
            if (/^(ISS|TIANHE|HUBBLE|NOAA|METEOR|STARLINK)/i.test(s.name) && labelled < 35) { label(s.name.slice(0, 24), p.x, p.y, '#d9f2ff', 10); labelled++; }
            drawn++;
          }
        }
        if (drawn > 0) {
          ctx.save(); ctx.font = `600 10px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
          ctx.fillStyle = 'rgba(8,15,23,0.72)'; ctx.beginPath(); ctx.roundRect(374, 82, 190, 22, 7); ctx.fill();
          ctx.fillStyle = '#dceaf3'; ctx.fillText(`God's Eye View · ${drawn} objet(s) affiché(s)`, 383, 93);
          ctx.restore();
        }
      },
    });
  },
};
