/* SunStay — global client behaviour (no inline scripts: strict CSP). */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const csrf = () => $('meta[name="csrf-token"]')?.content || '';

  // ---------- fetch helper with CSRF + JSON + timeout ----------
  async function api(url, { method = 'GET', body, signal, headers = {} } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });
    try {
      const res = await fetch(url, {
        method,
        credentials: 'same-origin',
        signal: ctrl.signal,
        headers: { Accept: 'application/json', 'X-Requested-With': 'fetch', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'X-CSRF-Token': csrf() } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = res.status === 204 ? null : await res.json().catch(() => ({}));
      if (!res.ok) { const err = new Error((data && data.error) || `Request failed (${res.status})`); err.status = res.status; throw err; }
      return data;
    } finally { clearTimeout(timer); }
  }

  // ---------- Toasts ----------
  const ICONS = { success: 'bi-check-circle-fill', error: 'bi-exclamation-octagon-fill', info: 'bi-info-circle-fill' };
  function dismiss(el) { el.classList.add('hide'); setTimeout(() => el.remove(), 350); }
  function toast(message, kind = 'success') {
    const stack = $('#toastStack');
    if (!stack) return;
    const el = document.createElement('div');
    el.className = `toast-sun ${kind}`;
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el.innerHTML = `<i class="bi ${ICONS[kind] || ICONS.info} ti"></i><div></div><button type="button" class="btn-close" aria-label="Dismiss"></button>`;
    el.children[1].textContent = message;
    stack.appendChild(el);
    wireToast(el);
  }
  function wireToast(el) {
    el.querySelector('.btn-close')?.addEventListener('click', () => dismiss(el));
    const ms = el.classList.contains('error') ? 8000 : 5000;
    let t = setTimeout(() => dismiss(el), ms);
    el.addEventListener('mouseenter', () => clearTimeout(t));
    el.addEventListener('mouseleave', () => { t = setTimeout(() => dismiss(el), 2000); });
  }
  $$('#toastStack .toast-sun').forEach(wireToast);

  // ---------- Double-submit protection (client layer; server enforces idempotency too) ----------
  function lockForm(form, submitter) {
    if (form.dataset.submitting === '1') return false;
    form.dataset.submitting = '1';
    form.classList.add('is-loading');
    $$('button[type="submit"], input[type="submit"]', form).forEach((b) => {
      if (b.hasAttribute('data-no-lock')) return;
      b.disabled = true;
      if (b === submitter || (!submitter && b === form.querySelector('[type="submit"]'))) {
        b.dataset.original = b.innerHTML;
        const text = b.dataset.loadingText || 'Please wait…';
        b.innerHTML = `<span class="spinner-border me-2" role="status" aria-hidden="true"></span>${text.replace(/[<>&]/g, '')}`;
      }
    });
    showProgress();
    return true;
  }
  function unlockForm(form) {
    delete form.dataset.submitting;
    form.classList.remove('is-loading');
    $$('button[type="submit"], input[type="submit"]', form).forEach((b) => {
      if (b.dataset.original) { b.innerHTML = b.dataset.original; delete b.dataset.original; }
      if (!b.hasAttribute('data-keep-disabled')) b.disabled = false;
    });
  }

  // Confirmation dialog for destructive actions (data-confirm="...")
  let pendingConfirm = null;
  function askConfirm(form, submitter) {
    const modalEl = $('#confirmModal');
    if (!modalEl || !window.bootstrap) return window.confirm(form.dataset.confirm);
    $('#confirmBody').textContent = form.dataset.confirm;
    pendingConfirm = { form, submitter };
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
    return false;
  }
  $('#confirmGo')?.addEventListener('click', () => {
    if (!pendingConfirm) return;
    const { form, submitter } = pendingConfirm;
    pendingConfirm = null;
    form.dataset.confirmed = '1';
    bootstrap.Modal.getInstance($('#confirmModal'))?.hide();
    if (form.requestSubmit) form.requestSubmit(submitter && submitter.form === form ? submitter : undefined); else form.submit();
  });

  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() === 'get' || form.hasAttribute('data-ajax')) return;
    if (form.classList.contains('needs-validation') && !form.checkValidity()) {
      e.preventDefault();
      form.classList.add('was-validated');
      form.querySelector(':invalid')?.focus();
      return;
    }
    if (form.dataset.confirm && form.dataset.confirmed !== '1') {
      e.preventDefault();
      if (askConfirm(form, e.submitter)) { form.dataset.confirmed = '1'; form.requestSubmit ? form.requestSubmit(e.submitter) : form.submit(); }
      return;
    }
    if (!lockForm(form, e.submitter)) e.preventDefault();
  }, true);

  // Restore forms when navigating back (bfcache) so buttons are not stuck disabled.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) { $$('form[data-submitting="1"]').forEach(unlockForm); hideProgress(); }
  });

  // ---------- Navigation progress bar ----------
  const bar = $('#progress');
  function showProgress() { if (!bar) return; bar.className = ''; void bar.offsetWidth; bar.classList.add('run'); }
  function hideProgress() { if (!bar) return; bar.classList.add('done'); setTimeout(() => { bar.className = ''; }, 400); }
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || a.target === '_blank') return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || url.hash && url.pathname === location.pathname) return;
    showProgress();
  });

  // ---------- Sticky nav shadow ----------
  const nav = $('#siteNav');
  const onScroll = () => nav && nav.classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // ---------- Reveal-on-scroll ----------
  const io = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 }) : null;
  function observeReveal(root = document) { $$('.reveal:not(.in)', root).forEach((el) => (io ? io.observe(el) : el.classList.add('in'))); }
  observeReveal();

  // ---------- Card photo slider (event delegation, works for dynamically rendered cards) ----------
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.l-card .nav-arrow');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const slides = btn.closest('.media').querySelector('.slides');
    slides.scrollBy({ left: slides.clientWidth * Number(btn.dataset.dir), behavior: 'smooth' });
  });
  document.addEventListener('scroll', (e) => {
    const slides = e.target;
    if (!(slides instanceof HTMLElement) || !slides.classList.contains('slides')) return;
    const idx = Math.round(slides.scrollLeft / slides.clientWidth);
    slides.parentElement.querySelectorAll('.dots span').forEach((d, i) => d.classList.toggle('on', i === idx));
  }, true);

  // ---------- Wishlist hearts: optimistic UI, single in-flight request per listing ----------
  const inflight = new Set();
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-wish]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    if (document.body.dataset.auth !== '1') {
      location.href = `/login`;
      return;
    }
    const id = btn.dataset.wish;
    if (inflight.has(id)) return; // ignore rapid repeat clicks
    inflight.add(id);
    const next = btn.getAttribute('aria-pressed') !== 'true';
    setHeart(id, next);
    try {
      const { saved } = await api(`/api/v1/wishlist/${id}`, { method: 'POST', body: { saved: next } });
      setHeart(id, saved);
      toast(saved ? 'Saved to your wishlist' : 'Removed from wishlist', 'success');
      if (!saved && document.querySelector('[data-wishlist-page]')) btn.closest('.l-card')?.remove();
    } catch (err) {
      setHeart(id, !next);
      toast(err.status === 401 ? 'Please log in to save stays.' : 'Could not update wishlist. Try again.', 'error');
    } finally {
      inflight.delete(id);
    }
  });
  function setHeart(id, saved) {
    $$(`[data-wish="${CSS.escape(id)}"]`).forEach((b) => {
      b.setAttribute('aria-pressed', String(saved));
      b.classList.toggle('saved', saved);
      if (saved) { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
      if (b.classList.contains('heart-btn')) {
        b.querySelector('i').className = `bi ${saved ? 'bi-heart-fill text-danger' : 'bi-heart'} me-1`;
        b.querySelector('span').textContent = saved ? 'Saved' : 'Save';
      }
    });
  }

  // ---------- Password show/hide & strength ----------
  document.addEventListener('click', (e) => {
    const t = e.target.closest('.pw-toggle');
    if (!t) return;
    const input = document.getElementById(t.dataset.target);
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    t.innerHTML = `<i class="bi ${show ? 'bi-eye-slash' : 'bi-eye'}"></i>`;
    t.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
  const pw = $('#password[autocomplete="new-password"]');
  if (pw) {
    pw.addEventListener('input', () => {
      const v = pw.value;
      let s = 0;
      if (v.length >= 8) s++;
      if (v.length >= 12) s++;
      if (/[A-Z]/.test(v) && /[a-z]/.test(v)) s++;
      if (/\d/.test(v)) s++;
      if (/[^A-Za-z0-9]/.test(v)) s++;
      const colors = ['#e5484d', '#e5484d', '#f5b301', '#f5b301', '#16a34a', '#16a34a'];
      const labels = ['Too weak', 'Weak', 'Okay', 'Good', 'Strong', 'Very strong'];
      $('#pwBar').style.width = `${(s / 5) * 100}%`;
      $('#pwBar').style.background = colors[s];
      $('#pwHint').textContent = v ? labels[s] : 'Use 8+ characters with letters and numbers.';
    });
  }

  // ---------- Animated counters ----------
  $$('[data-count]').forEach((el) => {
    const target = Number(el.dataset.count) || 0;
    if (!target) return;
    const isMoney = el.dataset.money === '1';
    const fmt = new Intl.NumberFormat('en-IN', isMoney ? { style: 'currency', currency: document.body.dataset.currency || 'INR', maximumFractionDigits: 0 } : {});
    const start = performance.now();
    const dur = 1100;
    const tick = (now) => {
      const p = Math.min(1, (now - start) / dur);
      el.textContent = fmt.format(Math.round(target * (1 - Math.pow(1 - p, 3))));
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  window.SunStay = { api, toast, lockForm, unlockForm, observeReveal, setHeart, $, $$ };
})();
