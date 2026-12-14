/* Listing page: availability-aware date picker, live price quote, guest stepper,
   gallery lightbox, location map, share. */
(() => {
  'use strict';
  const { api, toast } = window.SunStay;
  const $ = (s) => document.querySelector(s);
  const DAY = 864e5;
  const iso = (d) => d.toLocaleDateString('en-CA');
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: document.body.dataset.currency || 'INR', maximumFractionDigits: 0 });

  // ---------- Gallery lightbox ----------
  const lb = $('#lightbox');
  document.querySelectorAll('.gallery .g, .gallery .show-all').forEach((el) => {
    const open = (e) => {
      e.stopPropagation();
      const idx = Number(el.dataset.index) || 0;
      const modal = bootstrap.Modal.getOrCreateInstance(lb);
      bootstrap.Carousel.getOrCreateInstance($('#lbCarousel'), { interval: false }).to(idx);
      modal.show();
    };
    el.addEventListener('click', open);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } });
  });
  lb?.addEventListener('keydown', (e) => {
    const c = bootstrap.Carousel.getOrCreateInstance($('#lbCarousel'));
    if (e.key === 'ArrowRight') c.next();
    if (e.key === 'ArrowLeft') c.prev();
  });

  // ---------- Share ----------
  $('#shareBtn')?.addEventListener('click', async () => {
    const data = { title: document.title, url: location.href.split('#')[0] };
    try {
      if (navigator.share) await navigator.share(data);
      else { await navigator.clipboard.writeText(data.url); toast('Link copied to clipboard'); }
    } catch { /* user cancelled */ }
  });

  // ---------- Map (approximate area, like real rental sites, for host privacy) ----------
  const mapEl = $('#listing-map');
  if (mapEl && window.L) {
    const ll = [Number(mapEl.dataset.lat), Number(mapEl.dataset.lng)];
    const map = L.map(mapEl, { scrollWheelZoom: false }).setView(ll, 13);
    L.tileLayer(document.body.dataset.tiles, { maxZoom: 19, attribution: document.body.dataset.tilesAttr }).addTo(map);
    L.circle(ll, { radius: 600, color: '#f5b301', weight: 2, fillColor: '#ffc824', fillOpacity: 0.25 }).addTo(map);
    L.marker(ll, { icon: L.divIcon({ className: 'pin-wrap', html: '<div class="price-pin active"><i class="bi bi-house-door-fill"></i></div>', iconSize: null }) })
      .addTo(map).bindPopup('Exact location provided after booking.');
  }

  // ---------- Booking widget ----------
  const form = $('#book');
  if (!form) return;
  const listingId = form.dataset.listing;
  const maxGuests = Number(form.dataset.maxGuests);
  const maxNights = Number(form.dataset.maxNights) || 30;
  const loggedIn = form.dataset.loggedIn === 'true';
  const btn = $('#reserveBtn');
  const msg = $('#availMsg');
  const breakdown = $('#breakdown');
  const inEl = $('#bCheckIn');
  const outEl = $('#bCheckOut');
  const gEl = $('#bGuests');
  let booked = new Set();
  let pendingStart = null;
  let quoteCtrl = null;
  let fp = null;

  function setMsg(text, kind) {
    msg.className = `avail-msg mb-2 ${kind === 'ok' ? 'text-success' : kind === 'err' ? 'text-danger' : 'text-muted'}`;
    msg.innerHTML = text ? `<i class="bi ${kind === 'ok' ? 'bi-check-circle-fill' : kind === 'err' ? 'bi-x-circle-fill' : 'bi-info-circle'} me-1"></i>` : '';
    msg.append(document.createTextNode(text || ''));
  }

  function firstBookedAfter(start) {
    let best = null;
    booked.forEach((s) => { const d = parse(s); if (d > start && (!best || d < best)) best = d; });
    return best;
  }

  function guestsLabel() {
    const g = Number(gEl.value);
    $('#gLabel').textContent = `${g} guest${g === 1 ? '' : 's'}`;
    $('#gMinus').disabled = g <= 1;
    $('#gPlus').disabled = g >= maxGuests;
  }

  async function quote() {
    breakdown.classList.add('d-none');
    if (!inEl.value || !outEl.value) {
      btn.disabled = loggedIn;
      if (loggedIn) setMsg('Select your check-in and checkout dates', 'info'); else setMsg('', '');
      return;
    }
    if (quoteCtrl) quoteCtrl.abort();
    quoteCtrl = new AbortController();
    const ctrl = quoteCtrl;
    btn.disabled = true;
    setMsg('Checking availability…', 'info');
    try {
      const q = await api(`/api/v1/listings/${listingId}/quote`, { method: 'POST', body: { checkIn: inEl.value, checkOut: outEl.value, guests: Number(gEl.value) }, signal: ctrl.signal });
      if (ctrl !== quoteCtrl) return;
      const p = q.pricing;
      breakdown.innerHTML = `
        <div class="line"><span class="text-decoration-underline">${money.format(p.nightly)} × ${p.nights} night${p.nights === 1 ? '' : 's'}</span><span>${money.format(p.subtotal)}</span></div>
        ${p.cleaningFee ? `<div class="line"><span class="text-decoration-underline">Cleaning fee</span><span>${money.format(p.cleaningFee)}</span></div>` : ''}
        <div class="line"><span class="text-decoration-underline">Service fee</span><span>${money.format(p.serviceFee)}</span></div>
        <div class="line total"><span>Total</span><span>${money.format(p.total)}</span></div>`;
      breakdown.classList.remove('d-none');
      if (q.available) { setMsg('Your dates are available', 'ok'); btn.disabled = false; }
      else { setMsg('Those dates were just booked — please choose others', 'err'); refreshAvailability(); }
    } catch (err) {
      if (err.name === 'AbortError') return;
      setMsg(err.message, 'err');
    }
  }

  function syncInputs(dates) {
    $('#dIn').value = dates[0] ? dates[0].toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '';
    $('#dOut').value = dates[1] ? dates[1].toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '';
    inEl.value = dates[0] ? iso(dates[0]) : '';
    outEl.value = dates[1] ? iso(dates[1]) : '';
  }

  async function refreshAvailability() {
    try {
      const data = await api(`/api/v1/listings/${listingId}/availability`);
      booked = new Set(data.booked);
      fp && fp.redraw();
    } catch { /* picker still works; server validates */ }
  }

  function initPicker() {
    fp = window.flatpickr($('#dIn'), {
      mode: 'range',
      minDate: 'today',
      maxDate: new Date(Date.now() + 365 * DAY),
      showMonths: window.innerWidth > 992 ? 2 : 1,
      positionElement: $('#dateRange'),
      clickOpens: false,
      disable: [(d) => {
        if (pendingStart) {
          if (d < pendingStart) return true;
          if ((d - pendingStart) / DAY > maxNights) return true;
          const limit = firstBookedAfter(pendingStart);
          return Boolean(limit && d > limit);
        }
        return booked.has(iso(d)); // check-in nights must be free
      }],
      onChange(dates) {
        if (dates.length === 1) { pendingStart = dates[0]; syncInputs([dates[0]]); fp.redraw(); setMsg('Now choose your checkout date', 'info'); }
        if (dates.length === 2) {
          if (iso(dates[0]) === iso(dates[1])) { fp.clear(); return; }
          pendingStart = null; syncInputs(dates); fp.redraw(); fp.close(); quote();
        }
      },
      onClose(dates) { if (dates.length === 1) { pendingStart = null; fp.clear(); syncInputs([]); quote(); } },
      onReady(_, __, inst) {
        const clear = document.createElement('button');
        clear.type = 'button'; clear.className = 'btn btn-link btn-sm text-dark fw-semibold m-2'; clear.textContent = 'Clear dates';
        clear.addEventListener('click', () => { pendingStart = null; inst.clear(); syncInputs([]); inst.redraw(); quote(); });
        inst.calendarContainer.appendChild(clear);
      },
    });
    const open = () => fp.open();
    $('#dateRange').addEventListener('click', open);
    $('#dateRange').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    if (inEl.value && outEl.value) {
      fp.setDate([parse(inEl.value), parse(outEl.value)], false);
      syncInputs([parse(inEl.value), parse(outEl.value)]);
    }
  }

  $('#gMinus').addEventListener('click', () => { gEl.value = Math.max(1, Number(gEl.value) - 1); guestsLabel(); quote(); });
  $('#gPlus').addEventListener('click', () => { gEl.value = Math.min(maxGuests, Number(gEl.value) + 1); guestsLabel(); quote(); });

  // Not logged in: send to login and come straight back here afterwards.
  // window-level capture runs before app.js's document-level submit lock.
  window.addEventListener('submit', (e) => {
    if (e.target !== form) return;
    if (!loggedIn) {
      e.preventDefault();
      e.stopImmediatePropagation();
      location.href = `/login?next=${encodeURIComponent(location.pathname + (inEl.value ? `?checkIn=${inEl.value}&checkOut=${outEl.value}&guests=${gEl.value}` : ''))}`;
      return;
    }
    if (!inEl.value || !outEl.value) {
      e.preventDefault();
      e.stopImmediatePropagation();
      fp && fp.open();
    }
  }, true);
  if (!loggedIn) btn.disabled = false;

  guestsLabel();
  if (window.flatpickr) initPicker();
  refreshAvailability().then(quote);
})();
