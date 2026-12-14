(() => {
  'use strict';
  const input = document.getElementById('h-dates');
  if (!input || !window.flatpickr) return;
  const fmt = (d) => d.toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
  window.flatpickr(input, {
    mode: 'range',
    minDate: 'today',
    showMonths: window.innerWidth > 768 ? 2 : 1,
    dateFormat: 'M j',
    onChange(dates) {
      document.getElementById('h-in').value = dates[0] ? fmt(dates[0]) : '';
      document.getElementById('h-out').value = dates[1] ? fmt(dates[1]) : '';
    },
  });
  // Don't send empty params (cleaner, more cacheable URLs).
  document.getElementById('heroSearch').addEventListener('submit', (e) => {
    e.target.querySelectorAll('input[name]').forEach((i) => { if (!i.value) i.disabled = true; });
  });
})();
