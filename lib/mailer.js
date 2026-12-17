'use strict';
// Outbound email with no dependencies. Configure with MAIL_PROVIDER:
//   smtp     — SMTP_HOST, SMTP_PORT (587 STARTTLS or 465 TLS), SMTP_USER, SMTP_PASS
//              (works with Google Workspace / Microsoft 365 app passwords)
//   resend   — RESEND_API_KEY
//   postmark — POSTMARK_TOKEN
//   console  — (default) prints the message to the server log; for local development only
// Always set MAIL_FROM, e.g. "CB Motion Tracker <no-reply@example.org>".
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');

const env = process.env;
const provider = () => (env.MAIL_PROVIDER || 'console').toLowerCase();
const fromAddr = () => env.MAIL_FROM || 'CB Motion Tracker <no-reply@localhost>';
const isConfigured = () => provider() !== 'console';

async function sendMail({ to, subject, text }) {
  switch (provider()) {
    case 'resend': return httpSend('https://api.resend.com/emails', { Authorization: `Bearer ${env.RESEND_API_KEY}` }, { from: fromAddr(), to: [to], subject, text });
    case 'postmark': return httpSend('https://api.postmarkapp.com/email', { 'X-Postmark-Server-Token': env.POSTMARK_TOKEN, Accept: 'application/json' }, { From: fromAddr(), To: to, Subject: subject, TextBody: text, MessageStream: 'outbound' });
    case 'smtp': return smtpSend({ to, subject, text });
    default: console.log(`\n[mail:console] To: ${to}\nSubject: ${subject}\n\n${text}\n`); return { ok: true, console: true };
  }
}

async function httpSend(url, headers, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Mail provider error ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return { ok: true };
}

const addrOnly = (s) => (String(s).match(/<([^>]+)>/) || [null, s])[1].trim();
const clean = (s) => String(s).replace(/[\r\n]+/g, ' ');

function buildMessage({ to, subject, text }) {
  const body = String(text).replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
  return [
    `From: ${clean(fromAddr())}`, `To: ${clean(to)}`, `Subject: ${clean(subject)}`,
    `Date: ${new Date().toUTCString()}`, `Message-ID: <${crypto.randomUUID()}@${addrOnly(fromAddr()).split('@')[1] || 'localhost'}>`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', body,
  ].join('\r\n');
}

// Minimal SMTP client: EHLO, STARTTLS (587) or implicit TLS (465), AUTH LOGIN, one message.
function smtpSend({ to, subject, text }) {
  const host = env.SMTP_HOST, port = +env.SMTP_PORT || 587, implicit = port === 465;
  if (!host) return Promise.reject(new Error('SMTP_HOST is not set'));
  return new Promise((resolve, reject) => {
    let sock = implicit ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let buf = '', waiter = null;
    const timer = setTimeout(() => fail(new Error('SMTP timeout')), 20000);
    const fail = (e) => { clearTimeout(timer); try { sock.destroy(); } catch {} reject(e); };
    const onData = (d) => {
      buf += d.toString('utf8');
      const lines = buf.split('\r\n'); if (lines.length < 2) return;
      const last = lines[lines.length - 2];
      if (/^\d{3} /.test(last)) { const resp = buf; buf = ''; const w = waiter; waiter = null; w && w(resp); }
    };
    const attach = (s) => { s.on('data', onData); s.on('error', fail); };
    attach(sock);
    const read = () => new Promise((res) => (waiter = res));
    const cmd = async (line, expect) => {
      if (line != null) sock.write(line + '\r\n');
      const resp = await read(); const code = +resp.slice(0, 3);
      if (!expect.includes(code)) throw new Error(`SMTP ${line ? line.split(' ')[0] : 'greeting'} failed: ${resp.trim().slice(0, 200)}`);
      return resp;
    };
    (async () => {
      await cmd(null, [220]);
      let ehlo = await cmd('EHLO cb-motion-tracker', [250]);
      if (!implicit) {
        if (!/STARTTLS/i.test(ehlo)) throw new Error('SMTP server does not offer STARTTLS; refusing to send credentials in the clear');
        await cmd('STARTTLS', [220]);
        sock.removeListener('data', onData);
        sock = tls.connect({ socket: sock, servername: host }); attach(sock);
        await new Promise((res, rej) => { sock.once('secureConnect', res); sock.once('error', rej); });
        ehlo = await cmd('EHLO cb-motion-tracker', [250]);
      }
      if (env.SMTP_USER) {
        await cmd('AUTH LOGIN', [334]);
        await cmd(Buffer.from(env.SMTP_USER).toString('base64'), [334]);
        await cmd(Buffer.from(env.SMTP_PASS || '').toString('base64'), [235]);
      }
      await cmd(`MAIL FROM:<${addrOnly(fromAddr())}>`, [250]);
      await cmd(`RCPT TO:<${addrOnly(to)}>`, [250, 251]);
      await cmd('DATA', [354]);
      await cmd(buildMessage({ to, subject, text }) + '\r\n.', [250]);
      sock.write('QUIT\r\n'); clearTimeout(timer); sock.end(); resolve({ ok: true });
    })().catch(fail);
  });
}

module.exports = { sendMail, isConfigured, buildMessage };
