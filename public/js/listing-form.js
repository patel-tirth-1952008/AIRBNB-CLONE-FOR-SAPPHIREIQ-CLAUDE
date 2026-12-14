/* Listing create/edit form: drag & drop uploads with previews, client-side checks (server re-validates). */
(() => {
  'use strict';
  const input = document.getElementById('images');
  const drop = document.getElementById('dropzone');
  const previews = document.getElementById('previews');
  const errEl = document.getElementById('imgError');
  const form = document.getElementById('listingForm');
  const desc = document.getElementById('description');
  const MAX_BYTES = 6 * 1024 * 1024;
  const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];
  const existingCount = () => document.querySelectorAll('#existing .pv').length;
  const removedCount = () => document.querySelectorAll('#existing input[name="deleteImages"]:checked').length;
  const max = () => 8 - existingCount() + removedCount();
  let files = [];

  const counter = () => { document.getElementById('descCount').textContent = desc.value.length; };
  desc.addEventListener('input', counter); counter();

  function sync() {
    const dt = new DataTransfer();
    files.forEach((f) => dt.items.add(f));
    input.files = dt.files;
    previews.innerHTML = '';
    files.forEach((f, i) => {
      const url = URL.createObjectURL(f);
      const el = document.createElement('div');
      el.className = 'pv';
      el.innerHTML = `<img alt=""><button type="button" class="x" aria-label="Remove photo"><i class="bi bi-x-lg"></i></button>${i === 0 && existingCount() - removedCount() === 0 ? '<span class="cover">Cover</span>' : ''}`;
      el.querySelector('img').src = url;
      el.querySelector('img').onload = () => URL.revokeObjectURL(url);
      el.querySelector('.x').addEventListener('click', () => { files.splice(i, 1); sync(); });
      previews.appendChild(el);
    });
  }

  function add(list) {
    errEl.textContent = '';
    const problems = [];
    for (const f of list) {
      if (!TYPES.includes(f.type)) { problems.push(`${f.name}: unsupported format`); continue; }
      if (f.size > MAX_BYTES) { problems.push(`${f.name}: larger than 6 MB`); continue; }
      if (files.length >= max()) { problems.push(`Maximum ${8} photos per listing`); break; }
      if (files.some((x) => x.name === f.name && x.size === f.size)) continue;
      files.push(f);
    }
    if (problems.length) errEl.textContent = [...new Set(problems)].join(' · ');
    sync();
  }

  input.addEventListener('change', () => add(Array.from(input.files)));
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', (e) => add(Array.from(e.dataTransfer.files)));
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  drop.tabIndex = 0;

  document.querySelectorAll('#existing input[name="deleteImages"]').forEach((cb) => {
    cb.addEventListener('change', () => {
      cb.closest('.pv').classList.toggle('removed', cb.checked);
      cb.nextElementSibling.innerHTML = cb.checked ? '<i class="bi bi-arrow-counterclockwise"></i>' : '<i class="bi bi-trash"></i>';
    });
  });

  // Require at least one photo overall (runs before app.js's submit lock via window capture).
  window.addEventListener('submit', (e) => {
    if (e.target !== form) return;
    if (existingCount() - removedCount() + files.length < 1) {
      e.preventDefault();
      e.stopImmediatePropagation();
      errEl.textContent = 'Please add at least one photo.';
      drop.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, true);
})();
