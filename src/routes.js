import express from 'express';
import { all, get, run, now, tx, getSetting, setSetting } from './db.js';
import { aiStatus, ask } from './ai.js';
import { PRESETS, testInbox, oauthAvailable, oauthStartUrl, oauthFinish, sendMail } from './mail.js';
import { warmth, refreshDns } from './warmth.js';
import { writeTemplate, writeEmails, findLeads, suggestReply } from './prompts.js';
import { parseCSV, rowsToLeads, EMAIL_RE } from './util.js';
import { syncOne } from './worker.js';

export const api = express.Router();
export const oauth = express.Router();

const BASE_URL = () => (process.env.BASE_URL || `http://localhost:${process.env.PORT || 4747}`).replace(/\/$/, '');

class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };
const int = (v, d) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : d);

// ---------- status & settings ----------

api.get('/status', async (req, res) => {
  const counts = get(`SELECT
    (SELECT COUNT(*) FROM inboxes) inboxes,
    (SELECT COUNT(*) FROM leads) leads,
    (SELECT COUNT(*) FROM campaigns) campaigns,
    (SELECT COUNT(DISTINCT send_id) FROM messages WHERE direction='in' AND kind='reply' AND is_read=0) unread`);
  res.json({ ai: await aiStatus(), oauth: oauthAvailable(), counts, hasApiKey: !!(getSetting('api_key') || process.env.ANTHROPIC_API_KEY) });
});

api.post('/settings', (req, res) => {
  const { ai_mode, api_key } = req.body;
  if (ai_mode) setSetting('ai_mode', ai_mode === 'api' ? 'api' : 'claude-code');
  if (typeof api_key === 'string' && api_key.trim()) setSetting('api_key', api_key.trim());
  res.json({ ok: true });
});

api.post('/ai/test', async (req, res) => {
  const out = await ask({ system: 'Answer in one short sentence.', prompt: 'Say hello and confirm you are ready to write emails.', timeoutMs: 120_000 });
  res.json({ ok: true, answer: out.trim() });
});

// ---------- inboxes ----------

const publicInbox = (i) => ({
  id: i.id, kind: i.kind, email: i.email, from_name: i.from_name, signature: i.signature,
  daily_limit: i.daily_limit, warmup: !!i.warmup, last_error: i.last_error, last_sync_at: i.last_sync_at,
  created_at: i.created_at, warmth: warmth(i),
});

api.get('/inboxes', (req, res) => {
  res.json(all('SELECT * FROM inboxes ORDER BY id').map(publicInbox));
});

function saveInbox(cfg) {
  const existing = get('SELECT id FROM inboxes WHERE email=?', cfg.email);
  const cols = ['kind', 'email', 'from_name', 'smtp_host', 'smtp_port', 'smtp_secure', 'imap_host', 'imap_port', 'imap_secure', 'username', 'password', 'oauth_refresh', 'oauth_access', 'oauth_expires'];
  const vals = cols.map((c) => cfg[c] ?? null);
  if (existing) {
    run(`UPDATE inboxes SET ${cols.map((c) => `${c}=?`).join(', ')}, last_error=NULL WHERE id=?`, ...vals, existing.id);
    return existing.id;
  }
  const r = run(`INSERT INTO inboxes (${cols.join(', ')}, signature, created_at) VALUES (${cols.map(() => '?').join(', ')}, ?, ?)`, ...vals, cfg.from_name || '', now());
  return Number(r.lastInsertRowid);
}

api.post('/inboxes', async (req, res) => {
  const b = req.body;
  const email = String(b.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) fail('Enter the full email address.');
  if (!b.password) fail('Enter the password (or app password).');
  const servers = PRESETS[b.preset] || {
    smtp_host: b.smtp_host, smtp_port: int(b.smtp_port, 465), smtp_secure: int(b.smtp_port, 465) === 465 ? 1 : 0,
    imap_host: b.imap_host, imap_port: int(b.imap_port, 993), imap_secure: int(b.imap_port, 993) === 993 ? 1 : 0,
  };
  if (!servers.smtp_host || !servers.imap_host) fail('Enter the SMTP and IMAP server addresses. Your email provider lists them in its help pages.');
  const cfg = { kind: 'smtp', email, from_name: String(b.from_name || '').trim(), username: String(b.username || '').trim() || email, password: b.preset === 'gmail' ? String(b.password).replace(/\s+/g, '') : String(b.password), ...servers };
  await testInbox(cfg);
  const id = saveInbox(cfg);
  const inbox = get('SELECT * FROM inboxes WHERE id=?', id);
  await refreshDns(inbox, true).catch(() => {});
  res.json(publicInbox(get('SELECT * FROM inboxes WHERE id=?', id)));
});

api.patch('/inboxes/:id', (req, res) => {
  const i = get('SELECT * FROM inboxes WHERE id=?', req.params.id) || fail('Inbox not found');
  const b = req.body;
  run('UPDATE inboxes SET from_name=?, signature=?, daily_limit=?, warmup=? WHERE id=?',
    b.from_name ?? i.from_name, b.signature ?? i.signature, Math.max(1, Math.min(500, int(b.daily_limit, i.daily_limit))), b.warmup === undefined ? i.warmup : b.warmup ? 1 : 0, i.id);
  res.json(publicInbox(get('SELECT * FROM inboxes WHERE id=?', i.id)));
});

api.delete('/inboxes/:id', (req, res) => {
  run('DELETE FROM inboxes WHERE id=?', req.params.id);
  res.json({ ok: true });
});

api.post('/inboxes/:id/check', async (req, res) => {
  const i = get('SELECT * FROM inboxes WHERE id=?', req.params.id) || fail('Inbox not found');
  await refreshDns(i, true);
  await syncOne(get('SELECT * FROM inboxes WHERE id=?', i.id));
  res.json(publicInbox(get('SELECT * FROM inboxes WHERE id=?', i.id)));
});

oauth.get('/:provider/start', (req, res) => {
  res.redirect(oauthStartUrl(req.params.provider, `${BASE_URL()}/oauth/${req.params.provider}/callback`));
});

oauth.get('/:provider/callback', async (req, res) => {
  try {
    if (req.query.error) throw new Error(String(req.query.error_description || req.query.error));
    const cfg = await oauthFinish(req.params.provider, String(req.query.code), String(req.query.state), `${BASE_URL()}/oauth/${req.params.provider}/callback`);
    const id = saveInbox(cfg);
    refreshDns(get('SELECT * FROM inboxes WHERE id=?', id), true).catch(() => {});
    res.redirect('/#/inboxes');
  } catch (e) {
    res.redirect(`/#/inboxes?error=${encodeURIComponent(e.message)}`);
  }
});

// ---------- leads ----------

api.get('/lists', (req, res) => {
  res.json(all(`SELECT l.*, (SELECT COUNT(*) FROM leads WHERE list_id=l.id) count FROM lists l ORDER BY l.id DESC`));
});

api.get('/lists/:id/leads', (req, res) => {
  const leads = all(`SELECT l.*, b.reason blocked FROM leads l LEFT JOIN blocked b ON b.email=l.email WHERE l.list_id=? ORDER BY l.id`, req.params.id);
  res.json(leads.map((l) => ({ ...l, extra: JSON.parse(l.extra || '{}') })));
});

function insertLeads(listId, leads) {
  if (!Array.isArray(leads)) fail('No leads were sent.');
  let added = 0;
  const stmt = 'INSERT OR IGNORE INTO leads (list_id, email, first_name, last_name, company, title, website, notes, extra, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)';
  tx(() => {
    for (const l of leads) {
      const email = String(l.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) continue;
      const r = run(stmt, listId, email, l.first_name || '', l.last_name || '', l.company || '', l.title || '', l.website || '', l.notes || '', JSON.stringify(l.extra || {}), now());
      added += Number(r.changes);
    }
  });
  return added;
}

api.post('/lists/import', (req, res) => {
  const { name, csv } = req.body;
  if (!csv?.trim()) fail('The file is empty.');
  const { leads, skipped, error } = rowsToLeads(parseCSV(csv));
  if (error) fail(error);
  if (!leads.length) fail('No valid email addresses found in this file.');
  const listId = Number(run('INSERT INTO lists (name, source, created_at) VALUES (?,?,?)', String(name || 'Imported leads').slice(0, 120), 'csv', now()).lastInsertRowid);
  const added = insertLeads(listId, leads);
  res.json({ id: listId, added, skipped: skipped + (leads.length - added) });
});

api.post('/lists', (req, res) => {
  const { name, leads = [], source = 'claude', job_id } = req.body;
  const listId = Number(run('INSERT INTO lists (name, source, created_at) VALUES (?,?,?)', String(name || 'New leads').slice(0, 120), source, now()).lastInsertRowid);
  const added = insertLeads(listId, leads);
  if (job_id) run('UPDATE jobs SET list_id=? WHERE id=?', listId, job_id);
  res.json({ id: listId, added });
});

api.post('/lists/:id/leads', (req, res) => {
  get('SELECT id FROM lists WHERE id=?', req.params.id) || fail('List not found');
  res.json({ added: insertLeads(req.params.id, req.body.leads || []) });
});

api.patch('/lists/:id', (req, res) => {
  run('UPDATE lists SET name=? WHERE id=?', String(req.body.name || '').slice(0, 120) || 'Leads', req.params.id);
  res.json({ ok: true });
});

api.delete('/lists/:id', (req, res) => {
  run('DELETE FROM lists WHERE id=?', req.params.id);
  res.json({ ok: true });
});

api.delete('/leads/:id', (req, res) => {
  run('DELETE FROM leads WHERE id=?', req.params.id);
  res.json({ ok: true });
});

// Finding leads takes a few minutes, so it runs as a job the page checks on.
api.post('/find-leads', (req, res) => {
  const description = String(req.body.description || '').trim();
  if (description.length < 10) fail('Describe who you are looking for in a sentence or two.');
  const count = Math.max(5, Math.min(100, int(req.body.count, 20)));
  const id = Number(run('INSERT INTO jobs (kind, input, created_at) VALUES (?,?,?)', 'find_leads', JSON.stringify({ description, count }), now()).lastInsertRowid);
  // Each search and page visit is saved, so the page can show that Claude is still working.
  const steps = [];
  const onProgress = (step) => {
    steps.push({ ...step, at: now() });
    run('UPDATE jobs SET progress=? WHERE id=?', JSON.stringify(steps.slice(-300)), id);
  };
  findLeads(description, count, onProgress)
    .then((leads) => {
      const known = new Set(all('SELECT email FROM blocked').map((b) => b.email));
      const seen = new Set();
      const fresh = leads
        .map((l) => ({ ...l, email: l.email.trim().toLowerCase() }))
        .filter((l) => !known.has(l.email) && !seen.has(l.email) && seen.add(l.email))
        .map((l) => ({ ...l, exists: !!get('SELECT 1 FROM leads WHERE email=?', l.email) }));
      run("UPDATE jobs SET status='done', result=? WHERE id=?", JSON.stringify(fresh), id);
    })
    .catch((e) => run("UPDATE jobs SET status='failed', error=? WHERE id=?", e.message, id));
  res.json({ id });
});

const jobSummary = (j) => {
  const progress = JSON.parse(j.progress || '[]');
  const result = JSON.parse(j.result || 'null');
  const list = j.list_id ? get('SELECT id, name FROM lists WHERE id=?', j.list_id) : null;
  return {
    id: j.id, status: j.status, error: j.error, created_at: j.created_at, input: JSON.parse(j.input || 'null'),
    searches: progress.filter((p) => p.kind === 'search').length,
    pages: progress.filter((p) => p.kind === 'page').length,
    last_step_at: progress.at(-1)?.at || null,
    found: result ? result.length : null,
    list,
  };
};

api.get('/jobs', (req, res) => {
  res.json(all("SELECT * FROM jobs WHERE kind='find_leads' ORDER BY id DESC LIMIT 30").map(jobSummary));
});

api.get('/jobs/:id', (req, res) => {
  const j = get('SELECT * FROM jobs WHERE id=?', req.params.id) || fail('This search no longer exists.');
  res.json({ ...jobSummary(j), progress: JSON.parse(j.progress || '[]').slice(-12), result: JSON.parse(j.result || 'null') });
});

api.delete('/jobs/:id', (req, res) => {
  run("DELETE FROM jobs WHERE id=? AND status!='running'", req.params.id);
  res.json({ ok: true });
});

// ---------- writing ----------

api.post('/write/template', async (req, res) => {
  const about = String(req.body.about || '').trim();
  if (about.length < 15) fail('Tell Claude a bit more about what you offer.');
  res.json(await writeTemplate(about, !!req.body.followup));
});

api.post('/write/preview', async (req, res) => {
  const b = req.body;
  const about = String(b.about || '').trim();
  if (about.length < 15) fail('Tell Claude a bit more about what you offer.');
  const ids = (b.lead_ids || []).slice(0, 2).map(Number);
  if (!ids.length) fail('Pick some leads first.');
  const leads = all(`SELECT * FROM leads WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids);
  const sender = get('SELECT * FROM inboxes WHERE id=?', (b.inbox_ids || [])[0]) || { email: '', from_name: '' };
  const emails = await writeEmails({ about, research: b.research ? 1 : 0, followup: b.followup ? 1 : 0 }, leads, sender);
  res.json(emails.map((e) => ({ ...e, lead: leads.find((l) => l.id === Number(e.lead_id)) })));
});

// ---------- campaigns ----------

const campaignStats = (id) => get(`SELECT
  COUNT(*) total,
  SUM(status IN ('queued','sending')) waiting,
  SUM(sent_at IS NOT NULL) sent,
  SUM(replied_at IS NOT NULL) replied,
  SUM(status='bounced') bounced,
  SUM(status IN ('failed','stopped')) skipped
  FROM sends WHERE campaign_id=?`, id);

api.get('/campaigns', (req, res) => {
  res.json(all('SELECT * FROM campaigns ORDER BY id DESC').map((c) => ({ ...c, inbox_ids: JSON.parse(c.inbox_ids), stats: campaignStats(c.id) })));
});

api.get('/campaigns/:id', (req, res) => {
  const c = get('SELECT * FROM campaigns WHERE id=?', req.params.id) || fail('Campaign not found');
  const sends = all(`SELECT s.id, s.lead_id, s.status, s.subject, s.body, s.followup_body, s.drafted, s.sent_at, s.followup_at, s.replied_at, s.error,
    l.email, l.first_name, l.last_name, l.company, i.email inbox
    FROM sends s JOIN leads l ON l.id=s.lead_id LEFT JOIN inboxes i ON i.id=s.inbox_id WHERE s.campaign_id=? ORDER BY s.id`, c.id);
  res.json({ ...c, inbox_ids: JSON.parse(c.inbox_ids), stats: campaignStats(c.id), sends });
});

function validateCampaign(b) {
  const mode = b.mode === 'ai' ? 'ai' : 'template';
  const c = {
    name: String(b.name || '').trim().slice(0, 120) || `Campaign ${new Date().toLocaleDateString()}`,
    mode,
    about: String(b.about || '').trim(),
    research: b.research ? 1 : 0,
    subject: String(b.subject || '').trim(),
    body: String(b.body || '').trim(),
    followup: b.followup ? 1 : 0,
    followup_days: Math.max(1, Math.min(30, int(b.followup_days, 3))),
    followup_body: String(b.followup_body || '').trim(),
    inbox_ids: (b.inbox_ids || []).map(Number).filter((id) => get('SELECT 1 FROM inboxes WHERE id=?', id)),
    start_hour: Math.max(0, Math.min(23, int(b.start_hour, 9))),
    end_hour: Math.max(1, Math.min(24, int(b.end_hour, 17))),
    weekdays_only: b.weekdays_only === false ? 0 : 1,
  };
  if (mode === 'ai' && c.about.length < 15) fail('Tell Claude what you offer so it can write the emails.');
  if (mode === 'template' && (!c.subject || !c.body)) fail('The email needs a subject and a message.');
  if (mode === 'template' && c.followup && !c.followup_body) fail('Write the follow-up, or turn the follow-up off.');
  if (!c.inbox_ids.length) fail('Pick at least one inbox to send from.');
  if (c.end_hour <= c.start_hour) fail('The sending window must end after it starts.');
  return c;
}

// Add leads to a campaign. The same address is only ever emailed once per campaign,
// and blocked addresses (bounced, asked to stop) are skipped.
function addLeadsToCampaign(cid, leadIds) {
  const seen = new Set(all('SELECT l.email FROM sends s JOIN leads l ON l.id=s.lead_id WHERE s.campaign_id=?', cid).map((r) => r.email));
  let added = 0;
  for (const leadId of new Set(leadIds.map(Number))) {
    const lead = get('SELECT l.id, l.email, b.email blocked FROM leads l LEFT JOIN blocked b ON b.email=l.email WHERE l.id=?', leadId);
    if (!lead || lead.blocked || seen.has(lead.email)) continue;
    seen.add(lead.email);
    added += Number(run('INSERT OR IGNORE INTO sends (campaign_id, lead_id) VALUES (?,?)', cid, lead.id).changes);
  }
  return added;
}

// Leads are optional here: they can be added to the campaign later.
api.post('/campaigns', (req, res) => {
  const c = validateCampaign(req.body);
  const leadIds = req.body.lead_ids || [];
  const id = tx(() => {
    const r = run(`INSERT INTO campaigns (name, status, mode, about, research, subject, body, followup, followup_days, followup_body, inbox_ids, start_hour, end_hour, weekdays_only, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      c.name, req.body.start ? 'running' : 'draft', c.mode, c.about, c.research, c.subject, c.body, c.followup, c.followup_days, c.followup_body,
      JSON.stringify(c.inbox_ids), c.start_hour, c.end_hour, c.weekdays_only, now());
    const cid = Number(r.lastInsertRowid);
    addLeadsToCampaign(cid, leadIds);
    return cid;
  });
  res.json({ id });
});

api.post('/campaigns/:id/leads', (req, res) => {
  const c = get('SELECT * FROM campaigns WHERE id=?', req.params.id) || fail('Campaign not found');
  const leadIds = req.body.lead_ids || [];
  if (!leadIds.length) fail('Pick at least one lead.');
  const added = tx(() => addLeadsToCampaign(c.id, leadIds));
  // A finished campaign starts again for the new leads.
  if (added && c.status === 'done') run("UPDATE campaigns SET status='running' WHERE id=?", c.id);
  res.json({ added, skipped: leadIds.length - added });
});

api.patch('/campaigns/:id', (req, res) => {
  const c = get('SELECT * FROM campaigns WHERE id=?', req.params.id) || fail('Campaign not found');
  if (req.body.status) {
    const status = ['running', 'paused'].includes(req.body.status) ? req.body.status : fail('Unknown status');
    if (status === 'running') {
      run("UPDATE sends SET error=NULL WHERE campaign_id=? AND status='queued'", c.id);
    }
    run('UPDATE campaigns SET status=? WHERE id=?', status, c.id);
  }
  if (req.body.edit) {
    const v = validateCampaign({ ...c, inbox_ids: JSON.parse(c.inbox_ids), ...req.body.edit });
    run('UPDATE campaigns SET name=?, about=?, subject=?, body=?, followup=?, followup_days=?, followup_body=?, inbox_ids=?, start_hour=?, end_hour=?, weekdays_only=? WHERE id=?',
      v.name, v.about, v.subject, v.body, v.followup, v.followup_days, v.followup_body, JSON.stringify(v.inbox_ids), v.start_hour, v.end_hour, v.weekdays_only, c.id);
  }
  res.json({ ok: true });
});

api.patch('/sends/:id', (req, res) => {
  const s = get('SELECT * FROM sends WHERE id=?', req.params.id) || fail('Not found');
  if (s.status !== 'queued') fail('This email was already sent.');
  run('UPDATE sends SET subject=?, body=?, followup_body=? WHERE id=?', req.body.subject ?? s.subject, req.body.body ?? s.body, req.body.followup_body ?? s.followup_body, s.id);
  res.json({ ok: true });
});

api.delete('/sends/:id', (req, res) => {
  run("UPDATE sends SET status='stopped' WHERE id=? AND status IN ('queued','sent')", req.params.id);
  res.json({ ok: true });
});

api.delete('/campaigns/:id', (req, res) => {
  run('DELETE FROM campaigns WHERE id=?', req.params.id);
  res.json({ ok: true });
});

// ---------- replies ----------

api.get('/replies', (req, res) => {
  const rows = all(`SELECT m.send_id, MAX(m.date) last_date, SUM(m.is_read=0) unread, SUM(m.kind='reply') real
    FROM messages m WHERE m.direction='in' AND m.kind IN ('reply','auto') AND m.send_id IS NOT NULL GROUP BY m.send_id ORDER BY last_date DESC LIMIT 500`);
  res.json(rows.map((r) => {
    const last = get("SELECT from_name, from_addr, subject, body, kind FROM messages WHERE send_id=? AND direction='in' ORDER BY date DESC LIMIT 1", r.send_id);
    const s = get(`SELECT s.id, s.campaign_id, c.name campaign, l.first_name, l.last_name, l.company, l.email FROM sends s
      JOIN campaigns c ON c.id=s.campaign_id JOIN leads l ON l.id=s.lead_id WHERE s.id=?`, r.send_id);
    return s && { ...s, last_date: r.last_date, unread: r.unread, auto: !r.real, from: last.from_name || last.from_addr, subject: last.subject, preview: last.body.slice(0, 160) };
  }).filter(Boolean));
});

api.get('/threads/:sendId', (req, res) => {
  const s = get(`SELECT s.*, c.name campaign, c.about, l.first_name, l.last_name, l.company, l.email, i.email inbox_email FROM sends s
    JOIN campaigns c ON c.id=s.campaign_id JOIN leads l ON l.id=s.lead_id LEFT JOIN inboxes i ON i.id=s.inbox_id WHERE s.id=?`, req.params.sendId) || fail('Not found');
  const messages = all('SELECT id, direction, kind, from_addr, from_name, to_addr, subject, body, date FROM messages WHERE send_id=? ORDER BY date', s.id);
  run("UPDATE messages SET is_read=1 WHERE send_id=? AND direction='in'", s.id);
  res.json({ send: s, messages });
});

api.post('/threads/:sendId/reply', async (req, res) => {
  const s = get('SELECT s.*, l.email FROM sends s JOIN leads l ON l.id=s.lead_id WHERE s.id=?', req.params.sendId) || fail('Not found');
  const inbox = get('SELECT * FROM inboxes WHERE id=?', s.inbox_id) || fail('The inbox that sent this email is no longer connected.');
  const body = String(req.body.body || '').trim() || fail('Write a message first.');
  const lastIn = get("SELECT * FROM messages WHERE send_id=? AND direction='in' ORDER BY date DESC LIMIT 1", s.id);
  const thread = all('SELECT message_id FROM messages WHERE send_id=? AND message_id IS NOT NULL ORDER BY date', s.id).map((m) => m.message_id);
  const subject = lastIn?.subject ? (/^re:/i.test(lastIn.subject) ? lastIn.subject : `Re: ${lastIn.subject}`) : `Re: ${s.subject}`;
  const { messageId, text } = await sendMail(inbox, { to: lastIn?.from_addr || s.email, subject, text: body, inReplyTo: lastIn?.message_id || s.message_id, references: thread });
  run("INSERT INTO messages (inbox_id, send_id, direction, kind, message_id, in_reply_to, from_addr, to_addr, subject, body, date, is_read) VALUES (?,?,?,?,?,?,?,?,?,?,?,1)",
    inbox.id, s.id, 'out', 'manual', messageId, lastIn?.message_id || null, inbox.email, lastIn?.from_addr || s.email, subject, text, now());
  res.json({ ok: true });
});

api.post('/threads/:sendId/suggest', async (req, res) => {
  const s = get('SELECT s.*, c.about FROM sends s JOIN campaigns c ON c.id=s.campaign_id WHERE s.id=?', req.params.sendId) || fail('Not found');
  const inbox = get('SELECT * FROM inboxes WHERE id=?', s.inbox_id) || { email: '', from_name: '' };
  const messages = all('SELECT direction, body, date FROM messages WHERE send_id=? ORDER BY date', s.id);
  res.json(await suggestReply(messages, s.about || s.body, inbox));
});

api.post('/sync', async (req, res) => {
  await Promise.all(all('SELECT * FROM inboxes').map((i) => syncOne(i)));
  res.json({ ok: true });
});

// ---------- errors ----------

api.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (!(err instanceof UserError)) console.error(err);
  res.status(err instanceof UserError ? 400 : 500).json({ error: err.message || 'Something went wrong' });
});
