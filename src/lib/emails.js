'use strict';
/** Email templates (inline styles for email clients). All user-provided text is HTML-escaped. */
const config = require('../config');
const fmt = require('./format');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const url = (path) => `${config.appUrl}${path}`;

function layout(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;background:#fffbeb;font-family:Arial,Helvetica,sans-serif;color:#16130d">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 12px">
    <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #eeeae2">
      <tr><td style="background:linear-gradient(135deg,#ffda4d,#f5b301);padding:22px 28px;font-size:22px;font-weight:800">☀️ Sun<span style="color:#7a4a00">Stay</span></td></tr>
      <tr><td style="padding:28px">
        <h1 style="font-size:20px;margin:0 0 14px">${esc(title)}</h1>
        ${bodyHtml}
      </td></tr>
      <tr><td style="padding:16px 28px;background:#fcfaf5;color:#6b6457;font-size:12px">You received this email because of activity on your ${esc(config.appName)} account.</td></tr>
    </table>
  </td></tr></table></body></html>`;
}

const button = (href, label) => `<p style="margin:24px 0"><a href="${esc(href)}" style="background:#ffc824;color:#16130d;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px;display:inline-block">${esc(label)}</a></p>`;

function verifyEmail(user, token) {
  const link = url(`/verify-email/${token}`);
  return {
    to: user.email, toName: user.name, subject: 'Confirm your email for SunStay',
    text: `Hi ${user.name},\n\nConfirm your email address: ${link}\n\nThis link expires in 24 hours.`,
    html: layout('Confirm your email', `<p>Hi ${esc(user.name)}, welcome to SunStay! Please confirm this is your email address.</p>${button(link, 'Confirm email')}<p style="color:#6b6457;font-size:13px">This link expires in 24 hours. If you didn't sign up, you can ignore this email.</p>`),
  };
}

function resetPassword(user, token) {
  const link = url(`/reset/${token}`);
  return {
    to: user.email, toName: user.name, subject: 'Reset your SunStay password',
    text: `Hi ${user.name},\n\nReset your password: ${link}\n\nThis link expires in 30 minutes and can be used once. If you didn't ask for this, ignore this email.`,
    html: layout('Reset your password', `<p>Hi ${esc(user.name)}, we received a request to reset your password.</p>${button(link, 'Choose a new password')}<p style="color:#6b6457;font-size:13px">This link expires in 30 minutes and works once. If you didn't ask for this, you can safely ignore this email — your password won't change.</p>`),
  };
}

function stayRows(b, listing) {
  const p = b.pricing;
  return `<table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;margin:12px 0">
    <tr><td style="padding:6px 0;color:#6b6457">Stay</td><td align="right"><b>${esc(listing.title)}</b><br>${esc(listing.location)}, ${esc(listing.country)}</td></tr>
    <tr><td style="padding:6px 0;color:#6b6457">Dates</td><td align="right">${fmt.date(b.checkIn)} → ${fmt.date(b.checkOut)} (${p.nights} night${p.nights === 1 ? '' : 's'})</td></tr>
    <tr><td style="padding:6px 0;color:#6b6457">Guests</td><td align="right">${b.guests}</td></tr>
    <tr><td style="padding:10px 0;border-top:1px solid #eeeae2"><b>Total</b></td><td align="right" style="border-top:1px solid #eeeae2"><b>${fmt.money(p.total)}</b></td></tr>
  </table>`;
}

function bookingConfirmedGuest(b, listing, guest) {
  const link = url(`/trips/${b._id}`);
  return {
    to: guest.email, toName: guest.name, subject: `Booking confirmed: ${listing.title}`,
    text: `Hi ${guest.name}, your stay at ${listing.title} (${fmt.date(b.checkIn)} - ${fmt.date(b.checkOut)}) is confirmed. Total ${fmt.money(b.pricing.total)}. Details: ${link}`,
    html: layout('Your booking is confirmed ☀️', `<p>Hi ${esc(guest.name)}, pack your bags!</p>${stayRows(b, listing)}<p style="font-size:13px;color:#6b6457">Confirmation code <b>${String(b._id).slice(-8).toUpperCase()}</b></p>${button(link, 'View reservation')}`),
  };
}

function bookingConfirmedHost(b, listing, host, guest) {
  const payout = b.pricing.total - b.pricing.serviceFee;
  return {
    to: host.email, toName: host.name, subject: `New booking: ${listing.title}`,
    text: `${guest.name} booked ${listing.title} for ${fmt.date(b.checkIn)} - ${fmt.date(b.checkOut)}. Your payout: ${fmt.money(payout)}.`,
    html: layout('You have a new booking', `<p>Hi ${esc(host.name)}, <b>${esc(guest.name)}</b> just booked your place.</p>${stayRows(b, listing)}<p>Your payout: <b>${fmt.money(payout)}</b></p>${button(url('/host'), 'Open host dashboard')}`),
  };
}

function bookingCancelled(b, listing, recipient, { refunded } = {}) {
  return {
    to: recipient.email, toName: recipient.name, subject: `Booking cancelled: ${listing.title}`,
    text: `The booking for ${listing.title} (${fmt.date(b.checkIn)} - ${fmt.date(b.checkOut)}) was cancelled.${refunded ? ` A full refund of ${fmt.money(b.pricing.total)} has been issued.` : ''}`,
    html: layout('Booking cancelled', `<p>Hi ${esc(recipient.name)}, this reservation has been cancelled and the nights are open again.</p>${stayRows(b, listing)}${refunded ? `<p>A full refund of <b>${fmt.money(b.pricing.total)}</b> has been issued to the original payment method. Refunds usually arrive within 5–7 working days.</p>` : ''}`),
  };
}

module.exports = { verifyEmail, resetPassword, bookingConfirmedGuest, bookingConfirmedHost, bookingCancelled, esc };
