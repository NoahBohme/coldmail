// How "warm" (trusted) an inbox is, as a 0-100 score with a plain-language checklist.
import dns from 'node:dns/promises';
import { get, run, now } from './db.js';

const DAY = 86_400_000;
const FREE_PROVIDERS = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|icloud|me|aol|proton|protonmail)\./i;

async function txt(name) {
  try {
    return (await dns.resolveTxt(name)).map((parts) => parts.join(''));
  } catch {
    return [];
  }
}

export async function checkDns(email) {
  const domain = email.split('@')[1].toLowerCase();
  if (FREE_PROVIDERS.test(domain)) return { domain, provider: true, spf: true, dkim: true, dmarc: true };
  const [root, dmarc] = await Promise.all([txt(domain), txt(`_dmarc.${domain}`)]);
  const selectors = ['google', 'selector1', 'selector2', 'default', 'k1', 'k2', 's1', 's2', 'mail', 'dkim', 'zoho', 'mxvault', 'protonmail', 'sig1', 'smtp'];
  const dkimHits = await Promise.all(selectors.map((s) => txt(`${s}._domainkey.${domain}`)));
  let mx = [];
  try { mx = await dns.resolveMx(domain); } catch { /* none */ }
  return {
    domain,
    provider: false,
    mx: mx.length > 0,
    spf: root.some((r) => /^v=spf1/i.test(r)),
    dkim: dkimHits.some((r) => r.some((v) => /v=DKIM1|k=rsa|p=/i.test(v))),
    dmarc: dmarc.some((r) => /^v=DMARC1/i.test(r)),
  };
}

export async function refreshDns(inbox, force = false) {
  if (!force && inbox.dns_checked_at && now() - inbox.dns_checked_at < DAY) return JSON.parse(inbox.dns || '{}');
  const result = await checkDns(inbox.email);
  run('UPDATE inboxes SET dns=?, dns_checked_at=? WHERE id=?', JSON.stringify(result), now(), inbox.id);
  return result;
}

// How many cold emails this inbox may send today. New inboxes start low and ramp up.
export function dailyCap(inbox) {
  const days = Math.floor((now() - inbox.created_at) / DAY);
  if (!inbox.warmup) return inbox.daily_limit;
  return Math.min(inbox.daily_limit, 5 + days * 3);
}

export function warmth(inbox) {
  const d = JSON.parse(inbox.dns || '{}');
  const days = Math.floor((now() - inbox.created_at) / DAY);
  const since = now() - 30 * DAY;

  const sent = get("SELECT COUNT(*) n FROM sends WHERE inbox_id=? AND sent_at>?", inbox.id, since).n;
  const bounced = get("SELECT COUNT(*) n FROM sends WHERE inbox_id=? AND status='bounced' AND sent_at>?", inbox.id, since).n;
  const replied = get("SELECT COUNT(*) n FROM sends WHERE inbox_id=? AND replied_at IS NOT NULL AND sent_at>?", inbox.id, since).n;
  const wu = get("SELECT SUM(landed='inbox') ok, SUM(landed='spam') spam FROM warmups WHERE to_inbox=? AND sent_at>?", inbox.id, now() - 14 * DAY);
  const wuSeen = (wu.ok || 0) + (wu.spam || 0);

  const checks = [];
  const add = (ok, points, max, text, help) => checks.push({ ok, points: Math.round(points), max, text, help });

  if (d.provider) {
    add(true, 40, 40, 'Email authentication is handled by your provider');
  } else {
    add(!!d.spf, d.spf ? 15 : 0, 15, d.spf ? 'SPF record found' : 'No SPF record', 'Add an SPF record at your domain host so mail servers know you may send from this domain.');
    add(!!d.dkim, d.dkim ? 15 : 0, 15, d.dkim ? 'DKIM signature found' : 'No DKIM record found', 'Turn on DKIM in your email provider\'s settings and add the record it gives you.');
    add(!!d.dmarc, d.dmarc ? 10 : 0, 10, d.dmarc ? 'DMARC record found' : 'No DMARC record', 'Add a DMARC record, for example: v=DMARC1; p=none;');
  }

  add(days >= 14, Math.min(20, days * 1.5), 20, days >= 14 ? 'Connected for more than two weeks' : `Connected ${days} day${days === 1 ? '' : 's'} ago`, 'Inboxes earn trust slowly. Keep sending a little every day.');

  const bounceRate = sent ? bounced / sent : 0;
  const bouncePts = sent < 5 ? 10 : bounceRate < 0.02 ? 15 : bounceRate < 0.05 ? 8 : 0;
  add(sent < 5 || bounceRate < 0.02, bouncePts, 15, sent < 5 ? 'Not enough sent yet to judge bounces' : `${(bounceRate * 100).toFixed(1)}% of emails bounced`, 'Bounces hurt. Only email addresses you trust are real.');

  if (wuSeen) {
    const rate = (wu.ok || 0) / wuSeen;
    add(rate >= 0.9, rate * 15, 15, `${Math.round(rate * 100)}% of warm-up emails reached the inbox`, 'Warm-up emails that land in spam are moved back to the inbox, which teaches the provider to trust you.');
  } else {
    add(false, 5, 15, inbox.warmup ? 'Warm-up starts when you connect a second inbox' : 'Warm-up is off', 'Connect at least two inboxes and they will gently email each other.');
  }

  const replyRate = sent ? replied / sent : 0;
  add(replied > 0, Math.min(10, replyRate * 200), 10, replied ? `${replied} repl${replied === 1 ? 'y' : 'ies'} in the last 30 days` : 'No replies yet', 'Replies are the strongest signal that people want your email.');

  const score = Math.max(0, Math.min(100, Math.round(checks.reduce((s, c) => s + c.points, 0))));
  const label = score >= 70 ? 'Warm' : score >= 40 ? 'Warming up' : 'Cold';
  return { score, label, checks, cap: dailyCap(inbox), sentToday: sentToday(inbox.id) };
}

export function sentToday(inboxId) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return get(
    'SELECT (SELECT COUNT(*) FROM sends WHERE inbox_id=? AND sent_at>=?) + (SELECT COUNT(*) FROM sends WHERE inbox_id=? AND followup_at>=?) n',
    inboxId, start.getTime(), inboxId, start.getTime(),
  ).n;
}
