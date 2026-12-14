/* Payment page: opens Razorpay Checkout; the server verifies the signature before confirming. */
(() => {
  'use strict';
  const { api, toast } = window.SunStay;
  const data = JSON.parse(document.getElementById('checkoutData').textContent);
  const btn = document.getElementById('payBtn');
  const msg = document.getElementById('payMsg');
  const timerEl = document.getElementById('holdTimer');
  const original = btn.innerHTML;
  let left = Number(timerEl.dataset.seconds) || 0;

  const busy = (on, text) => {
    btn.disabled = on;
    btn.innerHTML = on ? `<span class="spinner-border me-2" role="status" aria-hidden="true"></span>${text}` : original;
  };

  // Hold countdown; when it runs out the dates are released server-side.
  const tick = () => {
    const m = Math.floor(left / 60); const s = left % 60;
    timerEl.textContent = `${m}:${String(s).padStart(2, '0')}`;
    if (left <= 0) {
      clearInterval(timer);
      btn.disabled = true;
      msg.className = 'small fw-semibold mt-2 text-center text-danger';
      msg.textContent = 'Time is up — the dates were released. Please reserve again.';
      return;
    }
    left -= 1;
  };
  const timer = setInterval(tick, 1000);
  tick();

  async function verify(resp) {
    busy(true, 'Confirming your booking…');
    try {
      const r = await api(`/trips/${data.bookingId}/pay/verify`, { method: 'POST', body: resp });
      location.href = r.redirect;
    } catch (err) {
      // The server stored a flash message; show the reservation page with it.
      toast(err.message || 'Payment could not be verified.', 'error');
      setTimeout(() => { location.href = `/trips/${data.bookingId}`; }, 1500);
    }
  }

  btn.addEventListener('click', () => {
    if (btn.disabled) return;
    if (!window.Razorpay) { toast('The payment window could not load. Check your connection and try again.', 'error'); return; }
    busy(true, 'Opening secure payment…');
    const rzp = new window.Razorpay({
      key: data.key,
      order_id: data.orderId,
      amount: data.amount,
      currency: 'INR',
      name: 'SunStay',
      description: data.description,
      prefill: { name: data.name, email: data.email },
      theme: { color: '#f5b301' },
      timeout: data.timeout,
      retry: { enabled: true, max_count: 3 },
      handler: verify,
      modal: { ondismiss: () => busy(false), confirm_close: true },
    });
    rzp.on('payment.failed', (e) => {
      msg.className = 'small fw-semibold mt-2 text-center text-danger';
      msg.textContent = (e && e.error && e.error.description) || 'Payment failed. You can try again.';
    });
    rzp.open();
  });
})();
