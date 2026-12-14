/* Explore page: live search against /api/v1/listings with debouncing, request cancellation,
   skeleton loading, empty states, infinite scroll, URL sync and a synced Leaflet map. */
(() => {
  'use strict';
  const { api, observeReveal } = window.SunStay;
  const $ = (s) => document.querySelector(s);
  const form = $('#searchForm');
  const grid = $('#grid');
  const empty = $('#empty');
  const countEl = $('#resultCount');
  const loadMore = $('#loadMore');
  const sentinel = $('#sentinel');
  // The filters modal lives inside the sticky (stacking-context) bar for no-JS submits; move it to
  // <body> so it layers above the backdrop, keeping its fields bound to the form via form="".
  const fm = $('#filtersModal');
  fm.querySelectorAll('input, select').forEach((el) => el.setAttribute('form', 'searchForm'));
  document.body.appendChild(fm);
  const i18n = JSON.parse($('#i18n').textContent);
  const wish = new Set(i18n.wishlist);
  const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: i18n.currency, maximumFractionDigits: 0 });
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let state = JSON.parse($('#initialResults').textContent);
  let items = state.items.slice();
  let controller = null;
  let debounceTimer = null;

  // ---------- Card renderer (mirror of views/partials/card.ejs) ----------
  function renderCard(l) {
    const imgs = l.images && l.images.length ? l.images : [l.image];
    const saved = wish.has(l.id);
    const many = imgs.length > 1;
    return `<a class="l-card" href="/listings/${esc(l.id)}" data-id="${esc(l.id)}">
      <div class="media">
        <div class="slides">${imgs.map((src, i) => `<img src="${esc(src)}" alt="${esc(l.title)} photo ${i + 1}" loading="lazy" decoding="async" width="720" height="684">`).join('')}</div>
        ${many ? `<button type="button" class="nav-arrow prev" data-dir="-1" aria-label="Previous photo"><i class="bi bi-chevron-left"></i></button>
        <button type="button" class="nav-arrow next" data-dir="1" aria-label="Next photo"><i class="bi bi-chevron-right"></i></button>
        <div class="dots">${imgs.map((_, i) => `<span class="${i === 0 ? 'on' : ''}"></span>`).join('')}</div>` : ''}
        ${l.avgRating >= 4.8 && l.reviewCount >= 2 ? '<span class="badge-top">Guest favourite</span>' : ''}
        <button type="button" class="heart ${saved ? 'saved' : ''}" data-wish="${esc(l.id)}" aria-pressed="${saved}" aria-label="Save to wishlist"><i class="bi bi-heart"></i></button>
      </div>
      <div class="meta">
        <div class="d-flex justify-content-between gap-2">
          <div class="title">${esc(l.location)}, ${esc(l.country)}</div>
          ${l.reviewCount ? `<span class="rating"><i class="bi bi-star-fill"></i>${Number(l.avgRating).toFixed(2)}</span>` : '<span class="rating text-muted">New</span>'}
        </div>
        <div class="sub text-truncate">${esc(l.title)}</div>
        <div class="sub">${l.bedrooms} bedroom${l.bedrooms === 1 ? '' : 's'} · ${l.maxGuests} guests</div>
        <div class="price mt-1"><b>${money.format(l.price)}</b> <span class="text-muted">night</span></div>
      </div>
    </a>`;
  }

  function skeletons(n = 8) {
    return Array.from({ length: n }, () => '<div><div class="skeleton sk-media"></div><div class="skeleton sk-line" style="width:70%"></div><div class="skeleton sk-line" style="width:45%"></div></div>').join('');
  }

  // ---------- Params <-> URL ----------
  function currentParams(page = 1) {
    const fd = new FormData(form);
    const p = new URLSearchParams();
    for (const [k, v] of fd.entries()) if (v !== '' && k !== 'amenities') p.set(k, v);
    fd.getAll('amenities').forEach((a) => p.append('amenities', a));
    if (p.get('sort') === 'recommended') p.delete('sort');
    if (page > 1) p.set('page', String(page));
    return p;
  }

  function updateFilterCount() {
    const fd = new FormData(form);
    const n = (fd.get('minPrice') ? 1 : 0) + (fd.get('maxPrice') ? 1 : 0) + fd.getAll('amenities').length + (fd.get('sort') && fd.get('sort') !== 'recommended' ? 1 : 0);
    const el = $('#filterCount');
    el.textContent = n;
    el.classList.toggle('d-none', !n);
  }

  // ---------- Fetch (race-safe: older in-flight requests are aborted) ----------
  async function run({ append = false } = {}) {
    const page = append ? state.page + 1 : 1;
    const params = currentParams(page);
    if (controller) controller.abort();
    controller = new AbortController();
    const myController = controller;

    if (!append) {
      grid.setAttribute('aria-busy', 'true');
      grid.innerHTML = skeletons();
      empty.classList.add('d-none');
      const urlParams = currentParams(1);
      history.replaceState(null, '', `/listings${urlParams.toString() ? `?${urlParams}` : ''}`);
    } else {
      loadMore.disabled = true;
      loadMore.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Loading';
    }

    try {
      const data = await api(`/api/v1/listings?${params}`, { signal: myController.signal });
      if (myController !== controller) return; // superseded
      state = data;
      items = append ? items.concat(data.items) : data.items.slice();
      const html = data.items.map(renderCard).join('');
      if (append) grid.insertAdjacentHTML('beforeend', html); else grid.innerHTML = html;
      grid.classList.remove('stagger'); void grid.offsetWidth; grid.classList.add('stagger');
      empty.classList.toggle('d-none', items.length > 0);
      const q = new FormData(form).get('q');
      countEl.textContent = `${data.total} stay${data.total === 1 ? '' : 's'}${q ? ` in “${q}”` : ''}`;
      loadMore.classList.toggle('d-none', data.page >= data.pages);
      drawMarkers();
      observeReveal(grid);
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (!append) grid.innerHTML = '';
      window.SunStay.toast(err.message || 'Could not load stays. Please try again.', 'error');
    } finally {
      if (myController === controller) {
        grid.setAttribute('aria-busy', 'false');
        loadMore.disabled = false;
        loadMore.textContent = 'Show more';
      }
    }
  }

  const debounced = (ms = 350) => { clearTimeout(debounceTimer); debounceTimer = setTimeout(() => run(), ms); };

  form.addEventListener('submit', (e) => { e.preventDefault(); run(); });
  $('#q').addEventListener('input', () => debounced(400));
  $('#guests').addEventListener('input', () => debounced(400));
  form.addEventListener('change', (e) => {
    if (e.target.id !== 'q' && e.target.id !== 'guests') debounced(50);
  });
  fm.addEventListener('change', updateFilterCount); // filters apply on "Show stays"
  $('#applyFilters').addEventListener('click', () => { updateFilterCount(); run(); });
  $('#clearFilters').addEventListener('click', () => {
    fm.querySelectorAll('input').forEach((i) => { if (i.type === 'checkbox') i.checked = false; else i.value = ''; });
    $('#sort').value = 'recommended';
    updateFilterCount();
  });

  // Categories
  document.getElementById('catBar').addEventListener('click', (e) => {
    const btn = e.target.closest('.cat');
    if (!btn) return;
    document.querySelectorAll('#catBar .cat').forEach((c) => c.classList.toggle('active', c === btn));
    $('#category').value = btn.dataset.cat;
    btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    run();
  });

  // Dates
  if (window.flatpickr) {
    const toIso = (d) => d.toLocaleDateString('en-CA');
    const ci = $('#checkIn').value; const co = $('#checkOut').value;
    window.flatpickr('#dates', {
      mode: 'range', minDate: 'today', dateFormat: 'M j', showMonths: window.innerWidth > 768 ? 2 : 1,
      defaultDate: ci && co ? [ci, co] : undefined,
      onClose(dates) {
        if (dates.length === 2) { $('#checkIn').value = toIso(dates[0]); $('#checkOut').value = toIso(dates[1]); run(); }
        else if (!dates.length && $('#checkIn').value) { $('#checkIn').value = ''; $('#checkOut').value = ''; run(); }
      },
    });
  }

  // Infinite scroll + button fallback
  loadMore.addEventListener('click', () => run({ append: true }));
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && !loadMore.classList.contains('d-none') && !loadMore.disabled && grid.getAttribute('aria-busy') !== 'true') run({ append: true });
    }, { rootMargin: '400px' }).observe(sentinel);
  }

  // ---------- Map ----------
  let map = null; let layer = null; const markers = new Map();
  const split = $('#split');
  const toggle = $('#mapToggle');

  function initMap() {
    if (map || !window.L) return;
    map = L.map('map', { scrollWheelZoom: true, zoomControl: true }).setView([20, 10], 2);
    L.tileLayer(document.body.dataset.tiles, { maxZoom: 19, attribution: document.body.dataset.tilesAttr }).addTo(map);
    layer = L.layerGroup().addTo(map);
  }

  function drawMarkers() {
    if (!map) return;
    layer.clearLayers();
    markers.clear();
    const pts = [];
    items.filter((l) => l.coords).forEach((l) => {
      const icon = L.divIcon({ className: 'pin-wrap', html: `<div class="price-pin">${esc(money.format(l.price))}</div>`, iconSize: null });
      const m = L.marker(l.coords, { icon, riseOnHover: true }).addTo(layer);
      m.bindPopup(`<a class="map-pop d-block text-dark" href="/listings/${esc(l.id)}"><img src="${esc(l.image)}" alt=""><div class="p"><div class="fw-bold text-truncate">${esc(l.title)}</div><div class="small text-muted">${esc(l.location)}, ${esc(l.country)}</div><div class="mt-1"><b>${esc(money.format(l.price))}</b> night ${l.reviewCount ? `· <i class="bi bi-star-fill text-warning"></i> ${Number(l.avgRating).toFixed(2)}` : ''}</div></div></a>`, { closeButton: false, offset: [0, -6] });
      markers.set(l.id, m);
      pts.push(l.coords);
    });
    if (pts.length) map.fitBounds(pts, { padding: [40, 40], maxZoom: 12 });
  }

  function setMap(show) {
    split.classList.toggle('with-map', show);
    toggle.querySelector('span').textContent = show ? 'Hide map' : 'Show map';
    toggle.querySelector('i').className = `bi ${show ? 'bi-list-ul' : 'bi-map'} ms-1`;
    if (show) { initMap(); setTimeout(() => { map.invalidateSize(); drawMarkers(); }, 60); }
    try { localStorage.setItem('ss-map', show ? '1' : '0'); } catch { /* private mode */ }
  }
  toggle.addEventListener('click', () => setMap(!split.classList.contains('with-map')));
  try { if (localStorage.getItem('ss-map') === '1' && window.innerWidth >= 992) setMap(true); } catch { /* ignore */ }

  // Highlight pin when hovering a card
  grid.addEventListener('mouseover', (e) => {
    const card = e.target.closest('.l-card');
    document.querySelectorAll('.price-pin.active').forEach((p) => p.classList.remove('active'));
    if (!card || !markers.has(card.dataset.id)) return;
    markers.get(card.dataset.id).getElement()?.querySelector('.price-pin')?.classList.add('active');
  });

  // Keep wishlist set in sync with toggles made on this page
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-wish]');
    if (b) setTimeout(() => { if (b.getAttribute('aria-pressed') === 'true') wish.add(b.dataset.wish); else wish.delete(b.dataset.wish); }, 0);
  });
})();
