// Plugin externe HyperMap — RealtyAPI (Centris.ca / Realtor.ca).
// La clé API reste côté serveur (/api/realty/*) ; le plugin n'a jamais accès au secret.
// Les recherches sont mises en cache côté serveur (10 min) pour économiser les crédits RealtyAPI.

const FONT = '"Inter", "Segoe UI", system-ui, sans-serif';
const STATE_DEFAULTS = {
  realtyProvider: 'centris', realtySearchType: 'For_Sale', realtyType: '',
  realtyBeds: '', realtyMaxPrice: '',
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => { const s = String(u || ''); return /^https?:\/\//i.test(s) ? s : ''; };
const fmtPrice = (p) => {
  const n = Number(p);
  if (!Number.isFinite(n) || n <= 0) return 'Prix n.d.';
  if (n >= 1e6) return `${(n / 1e6).toLocaleString('fr-CA', { maximumFractionDigits: 2 })} M$`;
  return `${Math.round(n).toLocaleString('fr-CA')} $`;
};
const fmtArea = (v, unit) => {
  const n = Number(v); if (!Number.isFinite(n) || n <= 0) return '';
  return `${Math.round(n).toLocaleString('fr-CA')} ${unit || 'pi²'}`;
};
const providerLabel = (id) => id === 'realtorca' ? 'Realtor.ca' : 'Centris.ca';

export default {
  id: 'realtyapi',
  name: 'RealtyAPI — Centris.ca / Realtor.ca',
  version: '1.0.0',
  description: 'Annonces immobilières Centris.ca et Realtor.ca via RealtyAPI : prix sur la carte, filtres et fiches détaillées.',
  activate(api) {
    for (const [k, v] of Object.entries(STATE_DEFAULTS)) { if (api.state.get(k) === undefined) api.state.set(k, v); }
    let status = null; // { configured, ... } depuis /api/realty/status
    let statusCheckedAt = 0;
    let listings = [], markers = [], meta = null, loading = false, error = null, errorAt = 0;
    let loadedSig = '', attemptedSig = '', pendingSig = '', pendingSince = 0, lastAttempt = 0, lastTarget = '', forceNext = false;
    let selectedId = null;
    let modal = null, modalBody = null, styleEl = null;
    let disposed = false;

    const getState = () => ({
      provider: String(api.state.get('realtyProvider') || 'centris'),
      searchType: String(api.state.get('realtySearchType') || 'For_Sale'),
      propertyType: String(api.state.get('realtyType') || ''),
      bedrooms: String(api.state.get('realtyBeds') || ''),
      maxPrice: String(api.state.get('realtyMaxPrice') || ''),
    });
    const querySig = (st, lon, lat, radiusKm) => `${st.provider}|${st.searchType}|${st.propertyType}|${radiusKm}|${st.bedrooms}|${st.maxPrice}|${lon.toFixed(2)}|${lat.toFixed(2)}`;
    const paramsFromState = (st, radiusKm) => {
      const p = new URLSearchParams({ provider: st.provider, searchType: st.searchType, radiusKm: String(radiusKm), resultCount: st.provider === 'realtorca' ? '100' : '6' });
      if (st.propertyType) p.set('propertyType', st.propertyType);
      if (st.bedrooms) p.set('bedrooms', st.bedrooms);
      if (st.maxPrice) p.set('priceRange', `max:${st.maxPrice}`);
      return p;
    };

    // ---------------------------------------------------------------- contrôles
    api.controls.add({ id: 'realty-enabled', label: 'Afficher les annonces immobilières', type: 'toggle', order: 1, hint: 'Active la recherche RealtyAPI autour de la cible (Centris.ca ou Realtor.ca) et affiche les prix sur la carte', get: () => api.state.get('realtyEnabled') === true, set: (v) => api.state.set('realtyEnabled', v === true) });
    api.controls.add({ id: 'realty-provider', label: 'Source immobilière', type: 'select', order: 2, hint: 'Centris.ca couvre le Québec ; Realtor.ca couvre le Canada (données via RealtyAPI, non officiel)', options: [{ value: 'centris', label: 'Centris.ca (Québec)' }, { value: 'realtorca', label: 'Realtor.ca (Canada)' }], get: () => String(api.state.get('realtyProvider') || 'centris'), set: (v) => api.state.set('realtyProvider', v) });
    api.controls.add({ id: 'realty-search-type', label: 'Transaction', type: 'select', order: 3, options: [{ value: 'For_Sale', label: 'À vendre' }, { value: 'For_Rent', label: 'À louer' }], get: () => String(api.state.get('realtySearchType') || 'For_Sale'), set: (v) => api.state.set('realtySearchType', v) });
    api.controls.add({ id: 'realty-type', label: 'Type de propriété', type: 'select', order: 4, options: [{ value: '', label: 'Tous' }, { value: 'House', label: 'Maison' }, { value: 'Condo', label: 'Condo' }, { value: 'Plex', label: 'Plex / multilogement' }, { value: 'Lot', label: 'Terrain' }, { value: 'Commercial', label: 'Commercial' }], get: () => String(api.state.get('realtyType') || ''), set: (v) => api.state.set('realtyType', v) });
    api.controls.add({ id: 'realty-beds', label: 'Chambres (minimum)', type: 'select', order: 5, options: [{ value: '', label: 'Toutes' }, { value: '1+', label: '1+' }, { value: '2+', label: '2+' }, { value: '3+', label: '3+' }, { value: '4+', label: '4+' }], get: () => String(api.state.get('realtyBeds') || ''), set: (v) => api.state.set('realtyBeds', v) });
    api.controls.add({ id: 'realty-max-price', label: 'Prix maximal', type: 'select', order: 6, options: [{ value: '', label: 'Tous' }, { value: '300000', label: '300 000 $' }, { value: '500000', label: '500 000 $' }, { value: '750000', label: '750 000 $' }, { value: '1000000', label: '1 M$' }, { value: '1500000', label: '1,5 M$' }, { value: '2000000', label: '2 M$' }, { value: '5000000', label: '5 M$' }], get: () => String(api.state.get('realtyMaxPrice') || ''), set: (v) => api.state.set('realtyMaxPrice', v) });
    api.controls.add({ id: 'realty-refresh', label: 'Mise à jour', type: 'buttons', order: 7, hint: 'Relancer une recherche (consomme 1 crédit RealtyAPI ; les recherches identiques sont sinon servies par le cache local)', buttons: [{ id: 'realty-force-refresh', label: 'Rafraîchir les annonces', title: 'Forcer une nouvelle requête RealtyAPI', onClick: () => { forceNext = true; lastAttempt = 0; error = null; } }] });
    api.controls.add({ id: 'realty-note', label: 'RealtyAPI — clé et crédits', type: 'note', order: 8, text: 'Rayon automatique : la recherche couvre l’emprise visible autour de la cible (plafonnée au maximum du fournisseur : 50 km Centris.ca, 80 km Realtor.ca ; l’horizon lointain est ignoré si la vue est plus large). Clé REALTYAPI_KEY configurable dans le menu 🔑 (stockée côté serveur dans .env ignoré par Git). Chaque recherche ou fiche détaillée consomme 1 crédit ; résultats en cache local (recherche 10 min, détails 60 min). Service non officiel, non affilié à Centris.ca ni Realtor.ca. Realtor.ca fournit les coordonnées dans la recherche ; Centris.ca enrichit les 6 premières annonces via leurs détails (1 crédit chacune). Recherches en cache 6 h, détails 7 jours (cache/realty) et servis hors-ligne même périmés ; « Rafraîchir » force un appel (crédits).' });

    // ---------------------------------------------------------------- DOM (fiche annonce)
    const injectStyle = () => {
      styleEl = document.createElement('style');
      styleEl.id = 'realtyapi-style';
      styleEl.textContent = `
        #realty-modal{z-index:46}.realty-card{width:min(680px,calc(100vw - 36px))}
        .realty-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px}
        .realty-provider{font-size:10px;text-transform:uppercase;letter-spacing:.07em;font-weight:700;padding:2px 8px;border-radius:999px;background:rgba(125,226,255,.12);color:#9fe7ff;border:1px solid rgba(125,226,255,.28)}
        .realty-price-big{font-size:24px;font-weight:750;letter-spacing:-.02em;color:#b8f5c8;margin:2px 0 4px}
        .realty-title-line{font-size:15px;font-weight:650;color:#f0f7fc;margin:0 0 4px;line-height:1.35}
        .realty-meta-line{font-size:12.4px;color:#c5d7e4;line-height:1.55}
        .realty-muted{font-size:11.5px;color:#96adc0;line-height:1.5}
        .realty-detail-box{margin-top:12px;border-top:1px solid rgba(255,255,255,.1);padding-top:12px}
        .realty-desc{font-size:12.6px;color:#dbe8f1;line-height:1.6;white-space:pre-wrap;margin:0 0 10px}
        .realty-photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:6px;margin:8px 0 10px}
        .realty-photos img{width:100%;height:86px;object-fit:cover;border-radius:8px;border:1px solid rgba(255,255,255,.1)}
        .realty-kv{display:grid;grid-template-columns:minmax(140px,40%) 1fr;gap:3px 10px;font-size:11.6px;line-height:1.45}
        .realty-kv .k{color:#8fa6b9}.realty-kv .v{color:#e4eef5;word-break:break-word}
        .realty-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}
        .realty-link{display:inline-flex;align-items:center;gap:6px;padding:7px 11px;border-radius:9px;background:rgba(125,226,255,.12);border:1px solid rgba(125,226,255,.3);color:#b9f0ff;text-decoration:none;font-size:12px;font-weight:650}
        .realty-link:hover{background:rgba(125,226,255,.2)}
      `;
      document.head.appendChild(styleEl);
    };
    const ensureModal = () => {
      if (modal) return;
      if (!styleEl) injectStyle();
      modal = document.createElement('div');
      modal.id = 'realty-modal';
      modal.className = 'modal hidden';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.innerHTML = '<div class="modal-card realty-card"><button class="modal-close" id="realty-close" aria-label="Fermer">×</button><div id="realty-body"></div></div>';
      (document.getElementById('app') || document.body).appendChild(modal);
      modalBody = modal.querySelector('#realty-body');
      modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
      modal.querySelector('#realty-close').addEventListener('click', closeModal);
    };
    const closeModal = () => { if (modal) modal.classList.add('hidden'); selectedId = null; };
    const renderSummary = (l) => {
      const url = safeUrl(l.url);
      const metaParts = [l.propertyType, l.bedrooms != null ? `${l.bedrooms} ch.` : '', l.bathrooms != null ? `${l.bathrooms} sdb` : '', l.livingArea != null ? fmtArea(l.livingArea, l.livingAreaUnit === 'sqm' ? 'm²' : 'pi²') : ''].filter(Boolean);
      return `
        <div class="realty-head"><span class="realty-provider">${esc(providerLabel(l.provider))}</span><span class="realty-muted">${esc(l.postalCode || '')}</span></div>
        <div class="realty-price-big">${esc(fmtPrice(l.price))}</div>
        <h2 class="realty-title-line" id="realty-title">${esc(l.address || 'Adresse non fournie')}</h2>
        <div class="realty-meta-line">${esc(metaParts.join(' · '))}</div>
        ${l.broker ? `<div class="realty-muted">Courtier / agence : ${esc(l.broker)}</div>` : ''}
        <div class="realty-actions">
          ${url ? `<a class="realty-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Voir l’annonce d’origine ↗</a>` : ''}
          <span class="realty-muted">${esc(providerLabel(l.provider))} · n° ${esc(l.id)}</span>
        </div>`;
    };
    const openListing = async (listing) => {
      ensureModal();
      selectedId = listing.id;
      modal.classList.remove('hidden');
      modalBody.innerHTML = `${renderSummary(listing)}<div class="realty-detail-box" id="realty-detail"><div class="realty-muted">Chargement des détails…</div></div>`;
      const detailEl = modalBody.querySelector('#realty-detail');
      try {
        const q = new URLSearchParams({ provider: listing.provider, id: listing.id });
        const res = await fetch(`/api/realty/details?${q.toString()}`);
        const data = await res.json().catch(() => ({}));
        if (selectedId !== listing.id) return;
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        const d = data.details || {};
        const extras = (Array.isArray(d.extras) ? d.extras : []).filter((x) => x && x.key && !/^(latitude|longitude|lat|lon|url|photo|photos)$/i.test(x.key));
        const photos = (Array.isArray(d.photos) ? d.photos : []).map(safeUrl).filter(Boolean).slice(0, 6);
        detailEl.innerHTML = `
          ${d.description ? `<p class="realty-desc">${esc(d.description)}</p>` : ''}
          ${photos.length ? `<div class="realty-photos">${photos.map((u) => `<img src="${esc(u)}" alt="Photo de l’annonce" loading="lazy" referrerpolicy="no-referrer">`).join('')}</div>` : ''}
          ${extras.length ? `<div class="realty-kv">${extras.map((x) => `<span class="k">${esc(x.key)}</span><span class="v">${esc(x.value)}</span>`).join('')}</div>` : ''}
          <div class="realty-muted" style="margin-top:8px">${data.cached ? 'Détails servis par le cache local' : 'Détails chargés depuis RealtyAPI'}${Number.isFinite(data.credits?.remaining) ? ` · ${data.credits.remaining} crédit(s) restant(s)` : ''}</div>`;
      } catch (err) {
        if (selectedId === listing.id) detailEl.innerHTML = `<div class="realty-muted">Détails indisponibles : ${esc((err && err.message) || err)}</div>`;
      }
    };

    // ---------------------------------------------------------------- clic sur marqueur
    const onMapClick = (ev) => {
      const d = ev?.detail; if (!d || !markers.length) return;
      let best = null, bestD = 24;
      for (const m of markers) {
        const dist = Math.hypot(m.x - d.x, m.y - d.y);
        if (dist <= bestD) { bestD = dist; best = m; }
      }
      if (best) { selectedId = best.listing.id; void openListing(best.listing); }
    };
    const onKey = (ev) => { if (ev.key === 'Escape' && modal && !modal.classList.contains('hidden')) closeModal(); };
    const onKeysUpdated = () => { status = null; statusCheckedAt = 0; error = null; lastAttempt = 0; loadedSig = ''; attemptedSig = ''; pendingSig = ''; pendingSince = performance.now(); };
    window.addEventListener('hypermap:map-click', onMapClick);
    window.addEventListener('keydown', onKey);
    window.addEventListener('hypermap:keys-updated', onKeysUpdated);

    // ---------------------------------------------------------------- rendu overlay
    const ensureStatus = async () => {
      if (status && performance.now() - statusCheckedAt < 15000) return status;
      try {
        const res = await fetch('/api/realty/status');
        status = await res.json();
      } catch { status = { configured: false, error: 'statut indisponible' }; }
      statusCheckedAt = performance.now();
      return status;
    };
    api.overlays.register({
      id: 'realtyapi-overlay', title: 'Annonces RealtyAPI', zIndex: 24,
      draw(ctx, frame) {
        if (disposed) return;
        if (frame.state.realtyEnabled !== true) { markers = []; return; }
        const now = performance.now();
        void ensureStatus();
        const st = getState();
        const cam = frame.camera.get();
        // Rayon déduit de l'emprise visible (pas de réglage manuel) ; plafonné au maximum du fournisseur.
        const fovY = Number(frame.pose?.fovY) || (42 * Math.PI / 180);
        const aspect = Number(frame.pose?.aspect) || (frame.width / Math.max(1, frame.height));
        const halfW = cam.distanceKm * Math.tan(fovY / 2) * aspect;
        const halfH = cam.distanceKm * Math.tan(fovY / 2);
        const maxRadius = st.provider === 'realtorca' ? 80 : 50;
        const radiusKm = Math.max(1, Math.round(Math.min(maxRadius, Math.max(halfW, halfH) * 1.15)));
        const targetSig = `${cam.lon.toFixed(2)}|${cam.lat.toFixed(2)}`;
        const sig = querySig(st, cam.lon, cam.lat, radiusKm);
        if (targetSig !== lastTarget) { lastTarget = targetSig; pendingSince = now; pendingSig = sig; }
        if (sig !== pendingSig) { pendingSig = sig; pendingSince = now; }
        const noKey = Boolean(status && status.configured === false);
        if (noKey) markers = [];
        if (!noKey && !loading && pendingSig === sig && pendingSince > 0 && now - pendingSince > 550 && now - lastAttempt > (error ? 15000 : 1200)) {
          if (sig !== loadedSig || forceNext) {
            const offline = navigator.onLine === false;
            const force = forceNext && !offline; forceNext = false;
            const params = paramsFromState(st, radiusKm);
            params.set('lat', cam.lat.toFixed(3)); params.set('lon', cam.lon.toFixed(3));
            if (force) params.set('refresh', '1');
            if (offline) params.set('offline', '1');
            loading = true; error = null; lastAttempt = now; attemptedSig = sig;
            const reqSig = sig;
            fetch(`/api/realty/search?${params.toString()}`)
              .then(async (res) => { const data = await res.json().catch(() => ({})); if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`); return data; })
              .then((data) => {
                if (disposed) return;
                if (loadedSig === sig || attemptedSig === reqSig) {
                  listings = Array.isArray(data.listings) ? data.listings : [];
                  meta = { provider: data.provider, providerLabel: data.providerLabel, cached: data.cached, stale: data.stale, offline: data.offline, credits: data.credits, total: data.total, withoutCoords: data.withoutCoords, enriched: data.enriched, fetchedAt: data.fetchedAt };
                  loadedSig = reqSig; error = null;
                }
              })
              .catch((err) => { error = (err && err.message) || String(err); errorAt = performance.now(); })
              .finally(() => { loading = false; });
          }
        } else if (sig === loadedSig && !error) {
          // rien à faire : données déjà chargées pour cette vue
        }

        // Marqueurs de prix (max 80, sans chevauchement des pastilles)
        const nextMarkers = [];
        const placed = [];
        if (!noKey && listings.length) {
          const sorted = [...listings].sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
          for (const l of sorted) {
            if (nextMarkers.length >= 80) break;
            if (!Number.isFinite(l.lat) || !Number.isFinite(l.lon)) continue;
            const p = frame.project(l.lon, l.lat, 0);
            if (!p.visible || p.x < 350 || p.x > frame.width - 14 || p.y < 78 || p.y > frame.height - 60) continue;
            const text = fmtPrice(l.price);
            ctx.font = `700 11px ${FONT}`;
            const tw = ctx.measureText(text).width;
            const bw = tw + 14, bh = 20;
            const bx = Math.max(356, Math.min(frame.width - bw - 8, p.x - bw / 2));
            const by = Math.max(88, Math.min(frame.height - 58 - bh, p.y - bh - 12));
            const rect = [bx, by, bx + bw, by + bh];
            if (placed.some((r) => !(rect[2] < r[0] || rect[0] > r[2] || rect[3] < r[1] || rect[1] > r[3]))) continue;
            placed.push(rect);
            const sel = selectedId === l.id;
            const accent = sel ? '#ffb347' : (l.provider === 'realtorca' ? '#ffd166' : '#8cecff');
            // tige + point d'ancrage
            ctx.strokeStyle = 'rgba(8,15,23,0.85)'; ctx.lineWidth = 2.2;
            ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x, by + bh); ctx.stroke();
            ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, Math.PI * 2); ctx.fillStyle = accent; ctx.fill();
            ctx.lineWidth = 1.4; ctx.strokeStyle = 'rgba(8,15,23,0.9)'; ctx.stroke();
            // pastille
            ctx.beginPath();
            if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, by, bw, bh, 7); else ctx.rect(bx, by, bw, bh);
            ctx.fillStyle = sel ? 'rgba(46,28,8,0.96)' : 'rgba(8,16,24,0.92)'; ctx.fill();
            ctx.lineWidth = 1.2; ctx.strokeStyle = sel ? '#ffb347' : 'rgba(140,236,255,0.55)'; ctx.stroke();
            ctx.fillStyle = sel ? '#ffe3b8' : '#eaf7ff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(text, bx + bw / 2, by + bh / 2 + 0.5);
            nextMarkers.push({ x: p.x, y: p.y, rect, listing: l });
          }
        }
        markers = nextMarkers;

        // Bandeau d'état (sous le bandeau God's Eye View)
        const provider = meta?.providerLabel || providerLabel(st.provider);
        let text;
        if (status && status.configured === false) text = 'RealtyAPI · clé non configurée (REALTYAPI_KEY côté serveur)';
        else if (error) text = listings.length ? `RealtyAPI (${provider}) · cache local (${listings.length} annonce(s)) · ${String(error).slice(0, 70)}` : `RealtyAPI (${provider}) · erreur : ${String(error).slice(0, 90)}`;
        else if (loading && !listings.length) text = `RealtyAPI (${provider}) · recherche…`;
        else {
          const bits = [`${listings.length} annonce(s)`];
          if (meta?.cached) bits.push(meta.stale || meta.offline ? 'cache (hors-ligne)' : 'cache');
          if (meta?.withoutCoords) bits.push(`${meta.withoutCoords} sans position`);
          if (meta?.credits && Number.isFinite(meta.credits.remaining)) bits.push(`${meta.credits.remaining} crédit(s)`);
          text = `RealtyAPI · ${provider} · ${bits.join(' · ')}`;
        }
        ctx.save();
        ctx.font = `600 10px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        const tw = ctx.measureText(text).width; const bw = Math.min(frame.width - 388, tw + 18);
        ctx.fillStyle = 'rgba(8,15,23,0.78)'; ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(374, 110, bw, 22, 7); else ctx.rect(374, 110, bw, 22);
        ctx.fill(); ctx.fillStyle = (status && status.configured === false) || error ? '#ffcf9a' : '#d7ecf7';
        ctx.fillText(text, 383, 121, bw - 16);
        ctx.restore();
      },
    });

    return () => {
      disposed = true;
      window.removeEventListener('hypermap:map-click', onMapClick);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('hypermap:keys-updated', onKeysUpdated);
      modal?.remove(); modal = null;
      styleEl?.remove(); styleEl = null;
    };
  },
};
