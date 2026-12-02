// The background loop: writes drafts, sends on schedule, reads replies, warms up inboxes.
import crypto from 'node:crypto';
import { all, get, run, now } from './db.js';
import { sendMail, syncInbox } from './mail.js';
import { writeEmails } from './prompts.js';
import { dailyCap, sentToday, refreshDns } from './warmth.js';
import { render, htmlToText, stripQuoted } from './util.js';

const MIN = 60_000;
const DAY = 86_400_000;
const SYNC_EVERY = 3 * MIN;
const DRAFT_AHEAD = 20;      // AI campaigns: keep this many emails written ahead of sending
const DRAFT_BATCH = 5;       // leads per Claude call

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function inSendWindow(c, t = new Date()) {
  const day = t.getDay();
  if (c.weekdays_only && (day === 0 || day === 6)) return false;
  const h = t.getHours();
  return h >= c.start_hour && h < c.end_hour;
}

const isBlocked = (email) => !!get('SELECT 1 FROM blocked WHERE email=?', email.toLowerCase());

export function block(email, reason) {
  run('INSERT OR IGNORE INTO blocked (email, reason, created_at) VALUES (?,?,?)', email.toLowerCase(), reason, now());
  run("UPDATE sends SET status='stopped' WHERE status IN ('queued','sent') AND lead_id IN (SELECT id FROM leads WHERE email=?)", email.toLowerCase());
}

// ---------- drafts (Claude writes every email) ----------

const drafting = new Set();

async function draftCampaign(c) {
  if (drafting.has(c.id)) return;
  const ready = get('SELECT COUNT(*) n FROM sends WHERE campaign_id=? AND status=? AND drafted=1', c.id, 'queued').n;
  if (ready >= DRAFT_AHEAD) return;
  const rows = all(
    `SELECT s.id send_id, l.* FROM sends s JOIN leads l ON l.id=s.lead_id
     WHERE s.campaign_id=? AND s.status='queued' AND s.drafted=0 ORDER BY s.id LIMIT ?`, c.id, DRAFT_BATCH);
  if (!rows.length) return;
  const inboxIds = JSON.parse(c.inbox_ids);
  const sender = get('SELECT * FROM inboxes WHERE id=?', inboxIds[0]) || { email: '' };
  drafting.add(c.id);
  try {
    log(`Writing ${rows.length} emails for "${c.name}"`);
    const emails = await writeEmails(c, rows, sender);
    for (const r of rows) {
      const e = emails.find((x) => Number(x.lead_id) === r.id);
      if (e?.subject && e?.body) {
        run('UPDATE sends SET subject=?, body=?, followup_body=?, drafted=1, error=NULL WHERE id=?', e.subject, e.body, e.followup || '', r.send_id);
      } else if (get('SELECT error FROM sends WHERE id=?', r.send_id).error?.startsWith('Claude skipped')) {
        run("UPDATE sends SET status='failed', error=? WHERE id=?", 'Claude could not write an email for this lead.', r.send_id);
      } else {
        run('UPDATE sends SET error=? WHERE id=?', 'Claude skipped this lead; it will try again.', r.send_id);
      }
    }
  } catch (e) {
    log('Draft error:', e.message);
    run('UPDATE campaigns SET status=? WHERE id=? AND status=?', 'paused', c.id, 'running');
    run('UPDATE sends SET error=? WHERE id IN (' + rows.map((r) => r.send_id).join(',') + ')', `Writing failed: ${e.message}`);
  } finally {
    drafting.delete(c.id);
  }
}

// ---------- sending ----------

function nextDue(inbox, campaigns) {
  for (const c of campaigns) {
    const ids = JSON.parse(c.inbox_ids);
    if (!ids.includes(inbox.id) || !inSendWindow(c)) continue;

    // Follow-ups first, from the inbox that sent the first email.
    if (c.followup) {
      const f = get(
        `SELECT s.*, l.email, l.extra, l.first_name, l.last_name, l.company, l.title, l.website, l.notes FROM sends s JOIN leads l ON l.id=s.lead_id
         WHERE s.campaign_id=? AND s.inbox_id=? AND s.status='sent' AND s.sent_at<=? ORDER BY s.sent_at LIMIT 1`,
        c.id, inbox.id, now() - c.followup_days * DAY);
      if (f) return { c, s: f, followup: true };
    }
    const s = get(
      `SELECT s.*, l.email, l.extra, l.first_name, l.last_name, l.company, l.title, l.website, l.notes FROM sends s JOIN leads l ON l.id=s.lead_id
       WHERE s.campaign_id=? AND s.status='queued' ${c.mode === 'ai' ? 'AND s.drafted=1' : ''} ORDER BY s.id LIMIT 1`, c.id);
    if (s) return { c, s, followup: false };
  }
  return null;
}

async function sendOne(inbox, { c, s, followup }) {
  if (isBlocked(s.email)) {
    run("UPDATE sends SET status='stopped' WHERE id=?", s.id);
    return;
  }
  // Claim it first so a slow send is never picked twice.
  if (!followup) run("UPDATE sends SET status='sending', inbox_id=? WHERE id=?", inbox.id, s.id);
  else run("UPDATE sends SET status='sending' WHERE id=?", s.id);

  const subject = c.mode === 'ai' ? s.subject : render(c.subject, s);
  try {
    if (!followup) {
      const body = c.mode === 'ai' ? s.body : render(c.body, s);
      const { messageId, text } = await sendMail(inbox, { to: s.email, subject, text: body });
      run("UPDATE sends SET status='sent', subject=?, body=?, message_id=?, sent_at=?, error=NULL WHERE id=?", subject, text, messageId, now(), s.id);
      run("INSERT INTO messages (inbox_id, send_id, direction, kind, message_id, from_addr, to_addr, subject, body, date, is_read) VALUES (?,?,?,?,?,?,?,?,?,?,1)",
        inbox.id, s.id, 'out', 'reply', messageId, inbox.email, s.email, subject, text, now());
      log(`Sent "${subject}" to ${s.email} from ${inbox.email}`);
    } else {
      const body = c.mode === 'ai' ? s.followup_body : render(c.followup_body, s);
      if (!body?.trim()) {
        run("UPDATE sends SET status='followed_up' WHERE id=?", s.id);
        return;
      }
      const reSubject = /^re:/i.test(subject) ? subject : `Re: ${subject}`;
      const { messageId, text } = await sendMail(inbox, { to: s.email, subject: reSubject, text: body, inReplyTo: s.message_id, references: [s.message_id] });
      run("UPDATE sends SET status='followed_up', followup_body=?, followup_message_id=?, followup_at=? WHERE id=?", text, messageId, now(), s.id);
      run("INSERT INTO messages (inbox_id, send_id, direction, kind, message_id, in_reply_to, from_addr, to_addr, subject, body, date, is_read) VALUES (?,?,?,?,?,?,?,?,?,?,?,1)",
        inbox.id, s.id, 'out', 'reply', messageId, s.message_id, inbox.email, s.email, reSubject, text, now());
      log(`Followed up with ${s.email}`);
    }
  } catch (e) {
    log('Send error:', e.message);
    run("UPDATE sends SET status=?, error=? WHERE id=?", followup ? 'sent' : 'queued', e.message, s.id);
    run('UPDATE inboxes SET last_error=?, next_send_at=? WHERE id=?', e.message, now() + 15 * MIN, inbox.id);
    throw e;
  }
}

async function sendTick() {
  const campaigns = all("SELECT * FROM campaigns WHERE status='running' ORDER BY id");
  if (!campaigns.length) return;
  for (const inbox of all('SELECT * FROM inboxes')) {
    if (inbox.next_send_at > now()) continue;
    if (sentToday(inbox.id) >= dailyCap(inbox)) continue;
    const due = nextDue(inbox, campaigns);
    if (!due) continue;
    try {
      await sendOne(inbox, due);
      // Space emails out like a person would: 3 to 9 minutes apart.
      run('UPDATE inboxes SET next_send_at=? WHERE id=?', now() + (3 + Math.random() * 6) * MIN, inbox.id);
    } catch { /* already recorded */ }
  }
  // A campaign is done when nothing is left to send or follow up.
  for (const c of campaigns) {
    const left = get(
      `SELECT COUNT(*) n FROM sends WHERE campaign_id=? AND (status IN ('queued','sending') OR (status='sent' AND ?))`, c.id, c.followup ? 1 : 0).n;
    // A campaign without leads yet keeps waiting for them.
    const total = get('SELECT COUNT(*) n FROM sends WHERE campaign_id=?', c.id).n;
    if (total && !left) run("UPDATE campaigns SET status='done' WHERE id=?", c.id);
  }
}

// ---------- reading replies ----------

const AUTO_SUBJECT = /out of (the )?office|automatic reply|auto(matic)?[- ]?reply|autosvar|fraværende|abwesenheit|vacation/i;
const UNSUBSCRIBE = /\b(unsubscribe|remove me|take me off|stop emailing|do not contact|don't contact|afmeld|frameld)\b/i;

function handleIncoming(inbox) {
  return async (m) => {
    const headers = m.headers;
    const messageId = m.messageId || null;
    if (messageId && get("SELECT 1 FROM messages WHERE message_id=? AND inbox_id=?", messageId, inbox.id)) return;

    const warmToken = headers.get('x-coldmail-warmup');
    if (warmToken) {
      run("UPDATE warmups SET landed='inbox' WHERE token=? AND landed IS NULL", String(warmToken));
      return 'seen';
    }

    const from = m.from?.value?.[0] || {};
    const fromAddr = (from.address || '').toLowerCase();
    const text = m.text || htmlToText(m.html);
    const refs = [m.inReplyTo, ...(Array.isArray(m.references) ? m.references : [m.references])].filter(Boolean);

    // Bounces: the mail server could not deliver one of ours.
    const isBounce = /mailer-daemon|postmaster|mail delivery/i.test(`${fromAddr} ${from.name || ''}`) || headers.get('content-type')?.value === 'multipart/report';
    if (isBounce) {
      const ids = [...new Set([...refs, ...(text.match(/<[^<>\s]+@[^<>\s]+>/g) || [])])];
      let send = null;
      for (const id of ids) {
        send = get("SELECT s.*, l.email FROM sends s JOIN leads l ON l.id=s.lead_id WHERE s.message_id=? OR s.followup_message_id=?", id, id);
        if (send) break;
      }
      if (!send) {
        const emails = (text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) || []).map((e) => e.toLowerCase());
        send = emails.length
          ? get(`SELECT s.*, l.email FROM sends s JOIN leads l ON l.id=s.lead_id WHERE s.inbox_id=? AND l.email IN (${emails.map(() => '?').join(',')}) AND s.status IN ('sent','followed_up') ORDER BY s.sent_at DESC LIMIT 1`, inbox.id, ...emails)
          : null;
      }
      if (send) {
        run("UPDATE sends SET status='bounced' WHERE id=?", send.id);
        block(send.email, 'bounced');
        run("INSERT INTO messages (inbox_id, send_id, direction, kind, message_id, from_addr, from_name, to_addr, subject, body, date, is_read) VALUES (?,?,?,?,?,?,?,?,?,?,?,1)",
          inbox.id, send.id, 'in', 'bounce', messageId, fromAddr, from.name || '', inbox.email, m.subject || '', text.slice(0, 4000), (m.date || new Date()).getTime());
      }
      return;
    }

    // Replies: match by thread headers, then by sender address.
    let send = null;
    for (const id of refs) {
      send = get("SELECT * FROM sends WHERE message_id=? OR followup_message_id=?", id, id);
      if (send) break;
      const out = get("SELECT send_id FROM messages WHERE message_id=? AND send_id IS NOT NULL", id);
      if (out) { send = get('SELECT * FROM sends WHERE id=?', out.send_id); break; }
    }
    if (!send && fromAddr) {
      send = get(
        `SELECT s.* FROM sends s JOIN leads l ON l.id=s.lead_id WHERE l.email=? AND s.inbox_id=? AND s.sent_at IS NOT NULL ORDER BY s.sent_at DESC LIMIT 1`,
        fromAddr, inbox.id);
    }
    if (!send) return; // not about our emails; leave it alone

    const auto = AUTO_SUBJECT.test(m.subject || '') || (headers.get('auto-submitted') && headers.get('auto-submitted') !== 'no') || headers.has('x-autoreply');
    const body = stripQuoted(text).slice(0, 20000);
    run("INSERT INTO messages (inbox_id, send_id, direction, kind, message_id, in_reply_to, from_addr, from_name, to_addr, subject, body, date, is_read) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      inbox.id, send.id, 'in', auto ? 'auto' : 'reply', messageId, m.inReplyTo || null, fromAddr, from.name || '', inbox.email, m.subject || '', body, (m.date || new Date()).getTime(), auto ? 1 : 0);
    if (!auto) {
      run("UPDATE sends SET status='replied', replied_at=COALESCE(replied_at, ?) WHERE id=?", now(), send.id);
      if (UNSUBSCRIBE.test(`${m.subject || ''} ${body.slice(0, 400)}`)) {
        const lead = get('SELECT email FROM leads WHERE id=?', send.lead_id);
        if (lead) block(lead.email, 'asked to stop');
      }
    }
  };
}

const syncing = new Set();
export async function syncOne(inbox) {
  if (syncing.has(inbox.id)) return;
  syncing.add(inbox.id);
  try {
    await syncInbox(inbox, {
      onMessage: handleIncoming(inbox),
      onWarmupInSpam: (token) => run("UPDATE warmups SET landed='spam' WHERE token=? AND landed IS NULL", token),
    });
  } catch (e) {
    run('UPDATE inboxes SET last_error=?, last_sync_at=? WHERE id=?', `Reading mail failed: ${e.message}`, now(), inbox.id);
  } finally {
    syncing.delete(inbox.id);
  }
}

async function syncTick() {
  for (const inbox of all('SELECT * FROM inboxes')) {
    if (!inbox.last_sync_at || now() - inbox.last_sync_at > SYNC_EVERY) await syncOne(inbox);
    refreshDns(inbox).catch(() => {});
  }
}

// ---------- warm-up between your own inboxes ----------

const WARM_SUBJECTS = ['quick question', 'notes from today', 'following up', 'thanks again', 'lunch next week?', 'the file you asked for', 'small update', 'catching up', 'about thursday', 'one more thing'];
const WARM_BODIES = [
  'Hi,\n\nJust checking that you got my last note. No rush at all.\n\nThanks',
  'Hey,\n\nThanks for the chat earlier. I wrote down the main points and will send them over later this week.\n\nBest',
  'Hi there,\n\nAre you free for a short call on Thursday afternoon? Let me know what works.\n\nCheers',
  'Hello,\n\nI went through the numbers again and they look fine to me. Happy to go ahead.\n\nThanks',
  'Hi,\n\nGood to hear from you. I will have a look tomorrow morning and get back to you.\n\nBest regards',
  'Hey,\n\nSmall update: everything is on track. I will keep you posted.\n\nThanks',
];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

async function warmupTick() {
  const inboxes = all('SELECT * FROM inboxes WHERE warmup=1');
  if (inboxes.length < 2) return;
  const hour = new Date().getHours();
  if (hour < 8 || hour >= 20) return;
  for (const from of inboxes) {
    if (from.next_warmup_at > now()) continue;
    const days = Math.floor((now() - from.created_at) / DAY);
    const perDay = Math.min(10, 2 + days);
    const since = new Date(); since.setHours(0, 0, 0, 0);
    const today = get('SELECT COUNT(*) n FROM warmups WHERE from_inbox=? AND sent_at>=?', from.id, since.getTime()).n;
    if (today >= perDay) continue;
    const to = pick(inboxes.filter((i) => i.id !== from.id));
    const token = crypto.randomBytes(8).toString('hex');
    try {
      await sendMail(from, { to: to.email, subject: pick(WARM_SUBJECTS), text: pick(WARM_BODIES), headers: { 'X-Coldmail-Warmup': token } });
      run('INSERT INTO warmups (from_inbox, to_inbox, token, sent_at) VALUES (?,?,?,?)', from.id, to.id, token, now());
    } catch (e) {
      run('UPDATE inboxes SET last_error=? WHERE id=?', `Warm-up: ${e.message}`, from.id);
    }
    const gap = (12 * 60) / perDay; // spread over a 12 hour day
    run('UPDATE inboxes SET next_warmup_at=? WHERE id=?', now() + gap * (0.6 + Math.random() * 0.8) * MIN, from.id);
  }
}

// ---------- loop ----------

let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    for (const c of all("SELECT * FROM campaigns WHERE status='running' AND mode='ai'")) draftCampaign(c); // runs in background
    await sendTick();
    await syncTick();
    await warmupTick();
  } catch (e) {
    log('Worker error:', e.message);
  } finally {
    busy = false;
  }
}

export function startWorker() {
  // Anything stuck "sending" from a crash goes back in the queue.
  run("UPDATE sends SET status='queued' WHERE status='sending' AND sent_at IS NULL");
  run("UPDATE sends SET status='sent' WHERE status='sending' AND sent_at IS NOT NULL");
  setTimeout(tick, 3000);
  setInterval(tick, 30_000);
}
