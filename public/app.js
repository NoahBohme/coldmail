// Coldmail front end. Plain JavaScript, no build step.
const app = document.getElementById('app');

// ---------- helpers ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $ = (sel, root = app) => root.querySelector(sel);
const $$ = (sel, root = app) => [...root.querySelectorAll(sel)];

async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) { location.href = '/login'; throw new Error('Please log in.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

let toastTimer;
function toast(msg, error = false) {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = `toast${error ? ' error' : ''}`;
  el.setAttribute('role', 'status');
  el.textContent = msg;
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), error ? 7000 : 3500);
}

// Run an async action from a button: disable it, show progress, report errors.
async function busy(btn, label, fn) {
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> ${esc(label)}`;
  try {
    return await fn();
  } catch (e) {
    toast(e.message, true);
  } finally {
    if (btn.isConnected) { btn.disabled = false; btn.innerHTML = old; }
  }
}

const go = (hash) => { location.hash = hash; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fullName = (l) => [l.first_name, l.last_name].filter(Boolean).join(' ');

function when(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

function meter(w) {
  const cls = w.score >= 70 ? 'warm' : w.score >= 40 ? 'warming' : 'cold';
  return `<div class="meter ${cls}" title="Warmth ${w.score} of 100">
    <div class="bar"><i style="width:${w.score}%"></i></div><b>${w.score}</b>
  </div><div class="meter-label">${esc(w.label)}</div>`;
}

const STATUS_TEXT = {
  draft: 'Not started', running: 'Sending', paused: 'Paused', done: 'Finished',
  queued: 'Waiting', sending: 'Sending', sent: 'Sent', followed_up: 'Followed up', replied: 'Replied',
  bounced: 'Bounced', stopped: 'Not sent', failed: 'Could not write',
};
const pill = (s) => `<span class="pill ${esc(s)}">${esc(STATUS_TEXT[s] || s)}</span>`;

let status = null;
async function loadStatus() {
  status = await api('GET', '/status');
  const badge = document.getElementById('unread');
  badge.hidden = !status.counts.unread;
  badge.textContent = status.counts.unread;
  return status;
}

// ---------- router ----------

const routes = [
  [/^\/?$/, viewCampaigns, 'campaigns'],
  [/^\/campaigns\/new$/, viewNewCampaign, 'campaigns'],
  [/^\/campaigns\/(\d+)$/, viewCampaign, 'campaigns'],
  [/^\/leads$/, viewLeads, 'leads'],
  [/^\/leads\/import$/, viewImport, 'leads'],
  [/^\/leads\/find$/, viewFind, 'leads'],
  [/^\/leads\/(\d+)$/, viewList, 'leads'],
  [/^\/replies$/, viewReplies, 'replies'],
  [/^\/replies\/(\d+)$/, viewThread, 'replies'],
  [/^\/inboxes$/, viewInboxes, 'inboxes'],
  [/^\/inboxes\/add$/, viewAddInbox, 'inboxes'],
  [/^\/settings$/, viewSettings, 'settings'],
];

let renderId = 0;
async function router() {
  const [path, query = ''] = location.hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(query);
  const match = routes.find(([re]) => re.test(path)) || routes[0];
  const args = path.match(match[0])?.slice(1) || [];
  $$('nav.tabs a', document).forEach((a) => a.classList.toggle('on', a.dataset.tab === match[2]));
  const id = ++renderId;
  try {
    await loadStatus();
    if (id !== renderId) return;
    await match[1](...args, params);
  } catch (e) {
    app.innerHTML = `<div class="notice error">${esc(e.message)}</div>`;
  }
  if (id === renderId) window.scrollTo(0, 0);
}
window.addEventListener('hashchange', router);
router();
setInterval(() => loadStatus().catch(() => {}), 60_000);

// ---------- campaigns ----------

async function viewCampaigns() {
  const campaigns = await api('GET', '/campaigns');
  const c = status.counts;
  const aiWarning = !status.ai.ready
    ? `<div class="notice warn">${esc(status.ai.detail)}. <a href="#/settings">Fix this in Settings</a> so Claude can write and find leads.</div>`
    : '';

  if (!campaigns.length) {
    app.innerHTML = `
      <h1>Send your first cold emails</h1>
      <p class="lead">Three steps. Claude helps with the writing and the finding.</p>
      ${aiWarning}
      <div class="panel">
        <ol class="steps">
          <li class="${c.inboxes ? 'done' : ''}">
            <div class="grow"><h3>Connect an inbox</h3><p class="muted small">Gmail, Outlook or any email with IMAP and SMTP.</p></div>
            <a class="btn ${c.inboxes ? '' : 'primary'}" href="#/inboxes/add">${c.inboxes ? 'Add another' : 'Connect inbox'}</a>
          </li>
          <li class="${c.leads ? 'done' : ''}">
            <div class="grow"><h3>Add the people you want to email</h3><p class="muted small">Upload a spreadsheet, or tell Claude who you are looking for.</p></div>
            <a class="btn ${!c.leads && c.inboxes ? 'primary' : ''}" href="#/leads">${c.leads ? 'Add more' : 'Add leads'}</a>
          </li>
          <li>
            <div class="grow"><h3>Start a campaign</h3><p class="muted small">Pick the leads, say what you offer, and press send.</p></div>
            <a class="btn ${c.leads && c.inboxes ? 'primary' : ''}" href="#/campaigns/new">New campaign</a>
          </li>
        </ol>
      </div>`;
    return;
  }

  app.innerHTML = `
    <div class="page-head">
      <div><h1>Campaigns</h1></div>
      <a class="btn primary" href="#/campaigns/new">New campaign</a>
    </div>
    ${aiWarning}
    <div class="rows">
      ${campaigns.map((x) => `
        <a class="row" href="#/campaigns/${x.id}">
          <div class="grow">
            <div class="title">${esc(x.name)}</div>
            <div class="sub">${x.mode === 'ai' ? 'Claude writes each email' : 'Template'}, started ${esc(when(x.created_at))}</div>
          </div>
          ${pill(x.status)}
          <div class="num"><b>${x.stats.sent || 0}</b><span>of ${x.stats.total} sent</span></div>
          <div class="num"><b>${x.stats.replied || 0}</b><span>replies</span></div>
        </a>`).join('')}
    </div>`;
}

const EXAMPLE_ABOUT = `I run a small bookkeeping firm in Leeds. We take over monthly bookkeeping and VAT for small restaurants for a fixed £150/month. I want a 15 minute call to see if it is a fit.`;

async function viewNewCampaign(params) {
  const [lists, inboxes] = await Promise.all([api('GET', '/lists'), api('GET', '/inboxes')]);
  if (!lists.length || !inboxes.length) {
    app.innerHTML = `
      <h1>New campaign</h1>
      <div class="panel empty">
        <h2>First, ${!inboxes.length ? 'connect an inbox' : 'add some leads'}</h2>
        <p class="muted">A campaign sends emails from your inbox to a list of leads.</p>
        <a class="btn primary" href="${!inboxes.length ? '#/inboxes/add' : '#/leads'}">${!inboxes.length ? 'Connect inbox' : 'Add leads'}</a>
      </div>`;
    return;
  }

  const listId = params.get('list') || lists[0].id;
  app.innerHTML = `
    <h1>New campaign</h1>
    <p class="lead">Fill in the four parts below, then press Start sending.</p>
    <label class="field"><span>Campaign name</span><input type="text" id="name" value="${esc(`${lists.find((l) => String(l.id) === String(listId))?.name || 'Campaign'}, ${new Date().toLocaleDateString([], { day: 'numeric', month: 'short' })}`)}"></label>

    <div class="section">
      <div class="section-head"><span class="n">1</span><div><h2>Who gets it</h2><p>Pick a list, then untick anyone you want to skip.</p></div></div>
      <label class="field"><span>Lead list</span>
        <select id="list">${lists.map((l) => `<option value="${l.id}" ${String(l.id) === String(listId) ? 'selected' : ''}>${esc(l.name)} (${l.count})</option>`).join('')}</select>
      </label>
      <div class="inline" style="margin-bottom:10px"><button class="link" id="all">Select all</button><button class="link" id="none">Select none</button><span class="muted small" id="picked"></span></div>
      <div class="lead-picker" id="leads"><div style="padding:14px"><span class="spinner"></span></div></div>
    </div>

    <div class="section">
      <div class="section-head"><span class="n">2</span><div><h2>What to say</h2><p>Let Claude write, or write it yourself.</p></div></div>
      <div class="choices three" id="mode">
        <label class="choice"><input type="radio" name="mode" value="ai" checked><b>Claude writes each email</b><span>A different, personal email for every lead.</span></label>
        <label class="choice"><input type="radio" name="mode" value="claude-template"><b>Claude writes a template</b><span>One email with each lead's name filled in. You can edit it.</span></label>
        <label class="choice"><input type="radio" name="mode" value="own"><b>I'll write it myself</b><span>Type your own email.</span></label>
      </div>
      <div id="about-wrap">
        <label class="field"><span>What do you offer, and what do you want from them?</span>
          <textarea id="about" placeholder="${esc(EXAMPLE_ABOUT)}"></textarea>
          <small>Write it like you'd explain it to a friend. Claude uses this to write the emails.</small>
        </label>
      </div>
      <div id="ai-extra">
        <label class="check"><input type="checkbox" id="research"><span>Let Claude visit each lead's website first<br><span class="muted small">More personal emails, but slower to write.</span></span></label>
        <div class="actions" style="margin-top:12px"><button id="preview">Show me two sample emails</button></div>
        <div id="samples" style="margin-top:16px"></div>
      </div>
      <div id="template-wrap" hidden>
        <div class="actions" id="write-wrap" style="margin-bottom:18px"><button class="primary" id="write">Write the template</button></div>
        <label class="field"><span>Subject</span><input type="text" id="subject"></label>
        <label class="field"><span>Message</span><textarea id="body" class="tall"></textarea></label>
        <div class="muted small">Click to add a blank that is filled in for each lead. <code>{{first_name|there}}</code> means "use 'there' if the name is missing".</div>
        <div class="vars" data-target="body"></div>
      </div>
    </div>

    <div class="section">
      <div class="section-head"><span class="n">3</span><div><h2>Send from</h2><p>Using more inboxes spreads the sending, so each one stays safe.</p></div></div>
      ${inboxes.map((i, n) => `
        <label class="check"><input type="checkbox" name="inbox" value="${i.id}" ${n === 0 || i.warmth.score >= 40 ? 'checked' : ''}>
          <span><b>${esc(i.email)}</b><br><span class="muted small">${esc(i.warmth.label)} inbox, sends up to ${i.warmth.cap} emails a day</span></span></label>`).join('')}
    </div>

    <div class="section">
      <div class="section-head"><span class="n">4</span><div><h2>When</h2><p>Emails go out slowly during these hours, a few minutes apart.</p></div></div>
      <div class="inline" style="margin-bottom:12px">Send between
        <select id="start">${[...Array(24).keys()].map((h) => `<option ${h === 9 ? 'selected' : ''}>${h}</option>`).join('')}</select> and
        <select id="end">${[...Array(24).keys()].map((h) => `<option ${h + 1 === 17 ? 'selected' : ''} value="${h + 1}">${h + 1}</option>`).join('')}</select> o'clock
      </div>
      <label class="check"><input type="checkbox" id="weekdays" checked><span>Only on weekdays</span></label>
      <label class="check"><input type="checkbox" id="followup" checked><span>If they don't reply, send one short follow-up after
        <select id="followup-days">${[2, 3, 4, 5, 7, 10, 14].map((d) => `<option ${d === 3 ? 'selected' : ''}>${d}</option>`).join('')}</select> days</span></label>
      <div id="followup-wrap" hidden style="margin-top:12px">
        <label class="field"><span>Follow-up message</span><textarea id="followup-body"></textarea><small>Sent as a reply in the same thread, so it needs no subject.</small></label>
        <div class="vars" data-target="followup-body"></div>
      </div>
    </div>

    <div class="sticky-actions actions">
      <button class="primary big" id="start-btn">Start sending</button>
      <button id="save-btn">Save for later</button>
    </div>`;

  // Leads picker
  async function loadLeads() {
    const leads = await api('GET', `/lists/${$('#list').value}/leads`);
    $('#leads').innerHTML = leads.length
      ? leads.map((l) => `<label class="check"><input type="checkbox" name="lead" value="${l.id}" ${l.blocked ? 'disabled' : 'checked'}>
          <span>${esc(l.email)} <span class="muted small">${esc([fullName(l), l.company].filter(Boolean).join(', '))}${l.blocked ? ` (${esc(l.blocked)}, won't be emailed)` : ''}</span></span></label>`).join('')
      : '<div style="padding:14px" class="muted">This list is empty.</div>';
    updatePicked();
  }
  const updatePicked = () => { $('#picked').textContent = `${$$('input[name=lead]:checked').length} selected`; };
  $('#list').onchange = loadLeads;
  $('#leads').onchange = updatePicked;
  $('#all').onclick = () => { $$('input[name=lead]:not(:disabled)').forEach((c) => (c.checked = true)); updatePicked(); };
  $('#none').onclick = () => { $$('input[name=lead]').forEach((c) => (c.checked = false)); updatePicked(); };
  await loadLeads();

  // Writing mode
  const mode = () => $('input[name=mode]:checked').value;
  function syncMode() {
    const m = mode();
    $('#about-wrap').hidden = m === 'own';
    $('#ai-extra').hidden = m !== 'ai';
    $('#template-wrap').hidden = m === 'ai';
    $('#write-wrap').hidden = m !== 'claude-template';
    $('#followup-wrap').hidden = m === 'ai' || !$('#followup').checked;
  }
  $('#mode').onchange = syncMode;
  $('#followup').onchange = syncMode;
  syncMode();

  // Placeholder buttons
  const extraKeys = new Set();
  const firstLeads = await api('GET', `/lists/${$('#list').value}/leads`).catch(() => []);
  firstLeads.slice(0, 50).forEach((l) => Object.keys(l.extra || {}).forEach((k) => extraKeys.add(k)));
  const vars = ['first_name|there', 'company', 'title', 'website', ...extraKeys];
  $$('.vars').forEach((box) => {
    box.innerHTML = vars.map((v) => `<button type="button" data-v="${esc(v)}">{{${esc(v)}}}</button>`).join('');
    box.onclick = (e) => {
      const v = e.target.dataset?.v;
      if (!v) return;
      const ta = document.getElementById(box.dataset.target);
      const pos = ta.selectionStart ?? ta.value.length;
      ta.value = `${ta.value.slice(0, pos)}{{${v}}}${ta.value.slice(ta.selectionEnd ?? pos)}`;
      ta.focus();
    };
  });

  const selectedLeads = () => $$('input[name=lead]:checked').map((c) => Number(c.value));
  const selectedInboxes = () => $$('input[name=inbox]:checked').map((c) => Number(c.value));

  $('#write').onclick = (e) => busy(e.currentTarget, 'Claude is writing…', async () => {
    const t = await api('POST', '/write/template', { about: $('#about').value, followup: $('#followup').checked });
    $('#subject').value = t.subject || '';
    $('#body').value = t.body || '';
    if (t.followup) $('#followup-body').value = t.followup;
    toast('Template written. Change anything you like.');
  });

  $('#preview').onclick = (e) => busy(e.currentTarget, 'Claude is writing…', async () => {
    const samples = await api('POST', '/write/preview', {
      about: $('#about').value, research: $('#research').checked, followup: $('#followup').checked,
      lead_ids: selectedLeads(), inbox_ids: selectedInboxes(),
    });
    $('#samples').innerHTML = samples.map((s) => `
      <div class="email">
        <div class="to">To ${esc(s.lead?.email || '')}</div>
        <div class="subj">${esc(s.subject)}</div>
        <pre>${esc(s.body)}</pre>
        ${s.followup ? `<hr><div class="to">Follow-up</div><pre>${esc(s.followup)}</pre>` : ''}
      </div>`).join('') + '<p class="muted small">Not quite right? Change what you wrote above and try again.</p>';
  });

  async function save(start, btn) {
    const m = mode();
    const body = {
      name: $('#name').value,
      mode: m === 'ai' ? 'ai' : 'template',
      about: $('#about').value,
      research: $('#research').checked,
      subject: $('#subject').value,
      body: $('#body').value,
      followup: $('#followup').checked,
      followup_days: $('#followup-days').value,
      followup_body: $('#followup-body').value,
      inbox_ids: selectedInboxes(),
      lead_ids: selectedLeads(),
      start_hour: $('#start').value,
      end_hour: $('#end').value,
      weekdays_only: $('#weekdays').checked,
      start,
    };
    await busy(btn, 'Saving…', async () => {
      const { id } = await api('POST', '/campaigns', body);
      toast(start ? 'Campaign started.' : 'Campaign saved.');
      go(`/campaigns/${id}`);
    });
  }
  $('#start-btn').onclick = (e) => save(true, e.currentTarget);
  $('#save-btn').onclick = (e) => save(false, e.currentTarget);
}

async function viewCampaign(id) {
  const c = await api('GET', `/campaigns/${id}`);
  const s = c.stats;
  const running = c.status === 'running';
  const outside = running && (() => {
    const d = new Date();
    return (c.weekdays_only && (d.getDay() === 0 || d.getDay() === 6)) || d.getHours() < c.start_hour || d.getHours() >= c.end_hour;
  })();

  app.innerHTML = `
    <p><a href="#/">Campaigns</a></p>
    <div class="page-head">
      <div><h1>${esc(c.name)}</h1><div class="inline">${pill(c.status)}<span class="muted small">${c.mode === 'ai' ? 'Claude writes each email' : 'Template'}, sends ${c.start_hour}:00 to ${c.end_hour}:00${c.weekdays_only ? ' on weekdays' : ''}</span></div></div>
      <div class="actions">
        ${c.status === 'running' ? '<button id="pause">Pause</button>' : ''}
        ${c.status === 'draft' || c.status === 'paused' ? '<button class="primary" id="resume">Start sending</button>' : ''}
        <button class="danger" id="delete">Delete</button>
      </div>
    </div>

    ${outside ? `<div class="notice">It's outside the sending hours right now. Emails go out from ${c.start_hour}:00.</div>` : ''}
    ${running && c.mode === 'ai' ? '<div class="notice">Claude writes the emails a few at a time, just before they go out. You can read and change each one below before it is sent.</div>' : ''}
    ${c.status === 'paused' && c.sends.some((x) => x.error) ? `<div class="notice error">Paused because of a problem: ${esc(c.sends.find((x) => x.error).error)}</div>` : ''}

    <div class="rows"><div class="row">
      <div class="num grow" style="text-align:left"><b>${s.sent || 0}</b><span>sent</span></div>
      <div class="num grow" style="text-align:left"><b>${s.replied || 0}</b><span>replied</span></div>
      <div class="num grow" style="text-align:left"><b>${s.waiting || 0}</b><span>waiting</span></div>
      <div class="num grow" style="text-align:left"><b>${s.bounced || 0}</b><span>bounced</span></div>
    </div></div>

    ${c.mode === 'template' ? `
      <details class="panel" id="edit-template">
        <summary>Edit the email</summary>
        <div style="margin-top:16px">
          <label class="field"><span>Subject</span><input type="text" id="t-subject" value="${esc(c.subject)}"></label>
          <label class="field"><span>Message</span><textarea id="t-body" class="tall">${esc(c.body)}</textarea></label>
          ${c.followup ? `<label class="field"><span>Follow-up</span><textarea id="t-followup">${esc(c.followup_body)}</textarea></label>` : ''}
          <p class="muted small">Changes apply to emails that have not been sent yet.</p>
          <button class="primary" id="t-save">Save changes</button>
        </div>
      </details>` : ''}

    <h2 style="margin:28px 0 12px">Emails</h2>
    <div class="rows">
      ${c.sends.map((x) => `
        <div class="row click" data-send="${x.id}">
          <div class="grow">
            <div class="title">${esc(fullName(x) || x.email)}${x.company ? ` <span class="muted">at ${esc(x.company)}</span>` : ''}</div>
            <div class="sub">${esc(x.subject || (c.mode === 'ai' ? (x.drafted ? '' : 'Not written yet') : c.subject))}</div>
          </div>
          <span class="muted small">${esc(when(x.replied_at || x.followup_at || x.sent_at))}</span>
          ${pill(x.status)}
        </div>
        <div class="send-detail" id="send-${x.id}" hidden style="padding:0 20px 20px"></div>`).join('')}
    </div>`;

  $('#pause')?.addEventListener('click', (e) => busy(e.currentTarget, 'Pausing…', async () => { await api('PATCH', `/campaigns/${id}`, { status: 'paused' }); router(); }));
  $('#resume')?.addEventListener('click', (e) => busy(e.currentTarget, 'Starting…', async () => { await api('PATCH', `/campaigns/${id}`, { status: 'running' }); toast('Campaign started.'); router(); }));
  $('#delete').onclick = (e) => {
    if (!confirm('Delete this campaign? Emails already sent stay sent.')) return;
    busy(e.currentTarget, 'Deleting…', async () => { await api('DELETE', `/campaigns/${id}`); go('/'); });
  };
  $('#t-save')?.addEventListener('click', (e) => busy(e.currentTarget, 'Saving…', async () => {
    await api('PATCH', `/campaigns/${id}`, { edit: { subject: $('#t-subject').value, body: $('#t-body').value, followup_body: $('#t-followup')?.value ?? c.followup_body } });
    toast('Saved.');
  }));

  $$('[data-send]').forEach((row) => {
    row.onclick = () => {
      const x = c.sends.find((y) => String(y.id) === row.dataset.send);
      const box = $(`#send-${x.id}`);
      box.hidden = !box.hidden;
      if (box.hidden) return;
      const editable = x.status === 'queued' && c.mode === 'ai' && x.drafted;
      const sentInfo = x.inbox ? `<p class="muted small">From ${esc(x.inbox)} to ${esc(x.email)}</p>` : `<p class="muted small">To ${esc(x.email)}</p>`;
      if (editable) {
        box.innerHTML = `${sentInfo}
          <label class="field"><span>Subject</span><input type="text" class="e-subject" value="${esc(x.subject)}"></label>
          <label class="field"><span>Message</span><textarea class="e-body tall">${esc(x.body)}</textarea></label>
          ${c.followup ? `<label class="field"><span>Follow-up</span><textarea class="e-followup">${esc(x.followup_body || '')}</textarea></label>` : ''}
          <div class="actions"><button class="primary e-save">Save</button><button class="danger e-skip">Don't send this one</button></div>`;
        $('.e-save', box).onclick = (e) => busy(e.currentTarget, 'Saving…', async () => {
          await api('PATCH', `/sends/${x.id}`, { subject: $('.e-subject', box).value, body: $('.e-body', box).value, followup_body: $('.e-followup', box)?.value });
          toast('Saved.');
        });
      } else if (x.body) {
        box.innerHTML = `${sentInfo}<div class="email"><div class="subj">${esc(x.subject)}</div><pre>${esc(x.body)}</pre>
          ${x.followup_at ? `<hr><div class="to">Follow-up, ${esc(when(x.followup_at))}</div><pre>${esc(x.followup_body)}</pre>` : ''}</div>
          ${x.replied_at ? `<a class="btn" href="#/replies/${x.id}">Read the reply</a>` : ''}
          ${x.status === 'sent' ? '<button class="danger e-skip">Don\'t follow up</button>' : ''}`;
      } else {
        box.innerHTML = `${sentInfo}<p class="muted">${x.error ? esc(x.error) : c.mode === 'ai' ? 'Claude writes this email shortly before it is sent.' : 'Uses the campaign template.'}</p>
          ${x.status === 'queued' ? '<button class="danger e-skip">Don\'t send this one</button>' : ''}`;
      }
      $('.e-skip', box)?.addEventListener('click', (e) => busy(e.currentTarget, 'Stopping…', async () => {
        await api('DELETE', `/sends/${x.id}`);
        toast('Stopped.');
        router();
      }));
    };
  });
}

// ---------- leads ----------

async function viewLeads() {
  const lists = await api('GET', '/lists');
  app.innerHTML = `
    <div class="page-head">
      <div><h1>Leads</h1><p class="lead">The people you want to email, in lists.</p></div>
      <div class="actions"><a class="btn" href="#/leads/import">Upload a spreadsheet</a><a class="btn primary" href="#/leads/find">Find leads with Claude</a></div>
    </div>
    ${lists.length ? `<div class="rows">${lists.map((l) => `
      <a class="row" href="#/leads/${l.id}">
        <div class="grow"><div class="title">${esc(l.name)}</div><div class="sub">${l.source === 'claude' ? 'Found by Claude' : 'Uploaded'} ${esc(when(l.created_at))}</div></div>
        <div class="num"><b>${l.count}</b><span>leads</span></div>
      </a>`).join('')}</div>` : `
      <div class="panel empty">
        <h2>No leads yet</h2>
        <p class="muted">Upload a CSV file from Excel, Google Sheets or any lead tool. It needs a column called <b>email</b>; columns like <b>first name</b>, <b>company</b> and <b>website</b> are used too.</p>
        <p class="muted">Or describe your ideal customer and Claude searches the web for them.</p>
      </div>`}`;
}

async function viewImport() {
  app.innerHTML = `
    <p><a href="#/leads">Leads</a></p>
    <h1>Upload a spreadsheet</h1>
    <p class="lead">Save your spreadsheet as CSV and drop it here. One column must be called email.</p>
    <label class="drop" id="drop">
      <input type="file" id="file" accept=".csv,text/csv,.txt" hidden>
      <h3>Drop a CSV file here</h3><p class="muted" style="margin:0 auto">or click to choose one</p>
    </label>
    <div id="after" hidden style="margin-top:20px" class="panel">
      <label class="field"><span>Name this list</span><input type="text" id="list-name"></label>
      <p class="muted" id="file-info"></p>
      <button class="primary" id="import">Add these leads</button>
    </div>`;
  let text = '';
  const drop = $('#drop');
  const read = async (file) => {
    if (!file) return;
    text = await file.text();
    $('#list-name').value = file.name.replace(/\.(csv|txt)$/i, '');
    const lines = text.split(/\r?\n/).filter((l) => l.trim()).length;
    $('#file-info').textContent = `${file.name}: about ${plural(Math.max(0, lines - 1), 'row')}. Rows without a valid email are skipped.`;
    $('#after').hidden = false;
  };
  $('#file').onchange = (e) => read(e.target.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); read(e.dataTransfer.files[0]); };
  $('#import').onclick = (e) => busy(e.currentTarget, 'Adding…', async () => {
    const r = await api('POST', '/lists/import', { name: $('#list-name').value, csv: text });
    toast(`Added ${plural(r.added, 'lead')}${r.skipped ? `, skipped ${r.skipped}` : ''}.`);
    go(`/leads/${r.id}`);
  });
}

async function viewFind() {
  app.innerHTML = `
    <p><a href="#/leads">Leads</a></p>
    <h1>Find leads with Claude</h1>
    <p class="lead">Describe who you want to reach. Claude searches the web and only keeps people whose email is published.</p>
    <div class="panel">
      <label class="field"><span>Who are you looking for?</span>
        <textarea id="desc" placeholder="Independent dental clinics in Manchester with their own website. Ideally the owner or practice manager."></textarea>
        <small>Be specific about the kind of business, the place, and the person's role.</small>
      </label>
      <div class="inline">
        <label>How many? <select id="count"><option>10</option><option selected>25</option><option>50</option></select></label>
        <button class="primary" id="go">Find leads</button>
      </div>
    </div>
    <div id="results"></div>`;

  const showJob = async (jobId) => {
    const res = $('#results');
    res.innerHTML = `<div class="panel"><p><span class="spinner"></span> &nbsp;Claude is searching the web. This usually takes 3 to 10 minutes.</p><p class="muted small">You can leave this page. Come back here to see the results.</p></div>`;
    $('#go').disabled = true;
    while (location.hash.startsWith('#/leads/find')) {
      const job = await api('GET', `/jobs/${jobId}`);
      if (job.status === 'running') { await new Promise((r) => setTimeout(r, 4000)); continue; }
      $('#go').disabled = false;
      if (job.status === 'failed') {
        res.innerHTML = `<div class="notice error">${esc(job.error)}</div>`;
        localStorage.removeItem('findJob');
        return;
      }
      $('#desc').value = job.input.description;
      renderResults(job.result || [], job.input.description);
      return;
    }
  };

  const renderResults = (leads, description) => {
    const res = $('#results');
    if (!leads.length) {
      res.innerHTML = '<div class="notice warn">Claude did not find anyone with a published email. Try a broader description or a bigger area.</div>';
      return;
    }
    res.innerHTML = `
      <h2 style="margin:8px 0 12px">Found ${plural(leads.length, 'lead')}</h2>
      <p class="muted">Untick anyone you don't want. Leads you already have are unticked.</p>
      <div class="table-wrap"><table class="leads">
        <thead><tr><th></th><th>Email</th><th>Name</th><th>Company</th><th>Why</th></tr></thead>
        <tbody>${leads.map((l, i) => `<tr>
          <td class="x"><input type="checkbox" class="pick" data-i="${i}" ${l.exists ? '' : 'checked'} aria-label="Keep ${esc(l.email)}"></td>
          <td>${esc(l.email)}${l.exists ? '<br><span class="muted small">Already in your leads</span>' : ''}</td>
          <td>${esc(fullName(l))}${l.title ? `<br><span class="muted small">${esc(l.title)}</span>` : ''}</td>
          <td>${l.website ? `<a href="${esc(/^https?:/.test(l.website) ? l.website : `https://${l.website}`)}" target="_blank" rel="noopener noreferrer">${esc(l.company || l.website)}</a>` : esc(l.company)}</td>
          <td class="muted small">${esc(l.notes)}${l.source ? `<br><a href="${esc(l.source)}" target="_blank" rel="noopener noreferrer">source</a>` : ''}</td>
        </tr>`).join('')}</tbody></table></div>
      <div class="panel">
        <label class="field"><span>Save to a new list called</span><input type="text" id="save-name" value="${esc(description.slice(0, 60))}"></label>
        <button class="primary" id="save">Save selected leads</button>
      </div>`;
    $('#save').onclick = (e) => busy(e.currentTarget, 'Saving…', async () => {
      const picked = $$('.pick:checked').map((c) => leads[Number(c.dataset.i)]);
      if (!picked.length) throw new Error('Tick at least one lead.');
      const r = await api('POST', '/lists', { name: $('#save-name').value, leads: picked, source: 'claude' });
      localStorage.removeItem('findJob');
      toast(`Saved ${plural(r.added, 'lead')}.`);
      go(`/leads/${r.id}`);
    });
  };

  $('#go').onclick = (e) => busy(e.currentTarget, 'Starting…', async () => {
    const { id } = await api('POST', '/find-leads', { description: $('#desc').value, count: $('#count').value });
    localStorage.setItem('findJob', id);
    showJob(id);
  });

  const pending = localStorage.getItem('findJob');
  if (pending) showJob(pending).catch(() => localStorage.removeItem('findJob'));
}

async function viewList(id) {
  const [lists, leads] = await Promise.all([api('GET', '/lists'), api('GET', `/lists/${id}/leads`)]);
  const list = lists.find((l) => String(l.id) === String(id));
  if (!list) throw new Error('This list no longer exists.');
  const extraKeys = [...new Set(leads.flatMap((l) => Object.keys(l.extra || {})))].slice(0, 3);
  app.innerHTML = `
    <p><a href="#/leads">Leads</a></p>
    <div class="page-head">
      <div><h1>${esc(list.name)}</h1><p class="lead">${plural(leads.length, 'lead')}</p></div>
      <div class="actions">
        <button id="rename">Rename</button>
        <button class="danger" id="delete">Delete list</button>
        <a class="btn primary" href="#/campaigns/new?list=${list.id}">Email these leads</a>
      </div>
    </div>
    <div class="table-wrap"><table class="leads">
      <thead><tr><th>Email</th><th>Name</th><th>Company</th>${extraKeys.map((k) => `<th>${esc(k.replace(/_/g, ' '))}</th>`).join('')}<th></th></tr></thead>
      <tbody>${leads.map((l) => `<tr>
        <td>${esc(l.email)}${l.blocked ? `<br><span class="pill bounced">${esc(l.blocked)}</span>` : ''}</td>
        <td>${esc(fullName(l))}${l.title ? `<br><span class="muted small">${esc(l.title)}</span>` : ''}</td>
        <td>${esc(l.company)}${l.website ? `<br><span class="muted small">${esc(l.website)}</span>` : ''}</td>
        ${extraKeys.map((k) => `<td>${esc(l.extra[k] || '')}</td>`).join('')}
        <td class="x"><button class="link danger" data-del="${l.id}" aria-label="Remove ${esc(l.email)}">Remove</button></td>
      </tr>`).join('')}</tbody></table></div>`;

  $('#rename').onclick = async () => {
    const name = prompt('New name for this list', list.name);
    if (!name) return;
    await api('PATCH', `/lists/${id}`, { name });
    router();
  };
  $('#delete').onclick = (e) => {
    if (!confirm(`Delete "${list.name}" and its ${leads.length} leads?`)) return;
    busy(e.currentTarget, 'Deleting…', async () => { await api('DELETE', `/lists/${id}`); go('/leads'); });
  };
  $$('[data-del]').forEach((b) => {
    b.onclick = () => busy(b, '', async () => { await api('DELETE', `/leads/${b.dataset.del}`); b.closest('tr').remove(); });
  });
}

// ---------- replies ----------

async function viewReplies() {
  const replies = await api('GET', '/replies');
  const real = replies.filter((r) => !r.auto);
  const auto = replies.filter((r) => r.auto);
  const row = (r) => `
    <a class="row ${r.unread ? 'unread' : ''}" href="#/replies/${r.id}">
      <div class="grow">
        <div class="title">${esc(fullName(r) || r.from)}${r.company ? ` <span class="muted">at ${esc(r.company)}</span>` : ''}</div>
        <div class="sub">${esc(r.preview)}</div>
      </div>
      <span class="muted small">${esc(r.campaign)}</span>
      <span class="muted small">${esc(when(r.last_date))}</span>
    </a>`;
  app.innerHTML = `
    <div class="page-head">
      <div><h1>Replies</h1><p class="lead">Everyone who answered, from all your inboxes.</p></div>
      <button id="sync">Check for new replies</button>
    </div>
    ${real.length ? `<div class="rows">${real.map(row).join('')}</div>` : `
      <div class="panel empty"><h2>No replies yet</h2><p class="muted">When someone answers one of your emails, it shows up here. Coldmail checks your inboxes every few minutes.</p></div>`}
    ${auto.length ? `<details><summary>${plural(auto.length, 'automatic reply', 'automatic replies')} (out of office and similar)</summary><div class="rows" style="margin-top:12px">${auto.map(row).join('')}</div></details>` : ''}`;
  $('#sync').onclick = (e) => busy(e.currentTarget, 'Checking…', async () => { await api('POST', '/sync'); router(); });
}

async function viewThread(sendId) {
  const { send, messages } = await api('GET', `/threads/${sendId}`);
  loadStatus().catch(() => {});
  app.innerHTML = `
    <p><a href="#/replies">Replies</a></p>
    <h1>${esc(fullName(send) || send.email)}</h1>
    <p class="lead">${esc(send.email)}${send.company ? `, ${esc(send.company)}` : ''}. Campaign: <a href="#/campaigns/${send.campaign_id}">${esc(send.campaign)}</a></p>
    <div class="panel">
      ${messages.map((m) => `
        <div class="msg ${m.direction}">
          <div class="meta"><b>${m.direction === 'in' ? esc(m.from_name || m.from_addr) : 'You'}</b>, ${esc(new Date(m.date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}${m.kind === 'auto' ? ' <span class="pill auto">Automatic reply</span>' : ''}${m.kind === 'bounce' ? ' <span class="pill bounced">Bounced</span>' : ''}</div>
          <pre>${esc(m.body)}</pre>
        </div>`).join('')}
    </div>
    <div class="panel">
      <label class="field"><span>Your answer</span><textarea id="reply" class="tall"></textarea>
        <small>Sent from ${esc(send.inbox_email || 'your inbox')}, in the same thread. Your signature is added.</small></label>
      <div class="actions"><button class="primary" id="send">Send reply</button><button id="suggest">Write it with Claude</button></div>
    </div>`;
  $('#suggest').onclick = (e) => busy(e.currentTarget, 'Claude is writing…', async () => {
    const r = await api('POST', `/threads/${sendId}/suggest`);
    $('#reply').value = r.body || '';
    $('#reply').focus();
  });
  $('#send').onclick = (e) => busy(e.currentTarget, 'Sending…', async () => {
    await api('POST', `/threads/${sendId}/reply`, { body: $('#reply').value });
    toast('Reply sent.');
    router();
  });
}

// ---------- inboxes ----------

async function viewInboxes(params) {
  const inboxes = await api('GET', '/inboxes');
  const err = params.get('error');
  app.innerHTML = `
    <div class="page-head">
      <div><h1>Inboxes</h1><p class="lead">The email accounts you send from.</p></div>
      <a class="btn primary" href="#/inboxes/add">Connect an inbox</a>
    </div>
    ${err ? `<div class="notice error">${esc(err)}</div>` : ''}
    ${inboxes.length ? `
      <p class="muted">Warmth shows how much email providers trust an inbox. New inboxes start cold and send only a few emails a day; the limit rises as they warm up. With two or more inboxes, they also gently email each other to build trust.</p>
      <div class="rows">${inboxes.map((i) => `
        <div class="row click" data-inbox="${i.id}">
          <div class="grow"><div class="title">${esc(i.email)}</div>
            <div class="sub">${i.last_error ? `<span style="color:var(--red)">${esc(i.last_error)}</span>` : `Sent ${i.warmth.sentToday} of ${i.warmth.cap} today`}</div></div>
          <div>${meter(i.warmth)}</div>
        </div>
        <div id="inbox-${i.id}" hidden style="padding:4px 20px 22px"></div>`).join('')}</div>` : `
      <div class="panel empty"><h2>No inboxes yet</h2><p class="muted">Connect the email account you want to send from. Use a separate address for cold email if you can, so your main inbox stays safe.</p><a class="btn primary" href="#/inboxes/add">Connect an inbox</a></div>`}`;

  $$('[data-inbox]').forEach((row) => {
    row.onclick = () => {
      const i = inboxes.find((x) => String(x.id) === row.dataset.inbox);
      const box = $(`#inbox-${i.id}`);
      box.hidden = !box.hidden;
      if (box.hidden) return;
      box.innerHTML = `
        <div class="cols">
          <div>
            <h3>Warmth checklist</h3>
            <ul class="checklist">${i.warmth.checks.map((c) => `<li class="${c.ok ? 'ok' : 'no'}">${esc(c.text)}${!c.ok && c.help ? `<small>${esc(c.help)}</small>` : ''}</li>`).join('')}</ul>
          </div>
          <div>
            <h3>Settings</h3>
            <label class="field"><span>Your name</span><input type="text" class="f-name" value="${esc(i.from_name)}"><small>Shown as the sender.</small></label>
            <label class="field"><span>Signature</span><textarea class="f-sig" style="min-height:80px">${esc(i.signature)}</textarea></label>
            <label class="field"><span>Most emails per day</span><input type="number" min="1" max="500" class="f-limit" value="${i.daily_limit}"><small>30 to 50 is a safe maximum for one inbox.</small></label>
            <label class="check"><input type="checkbox" class="f-warm" ${i.warmup ? 'checked' : ''}><span>Warm up this inbox<br><span class="muted small">Start slow and email your other inboxes a little each day.</span></span></label>
          </div>
        </div>
        <div class="actions" style="margin-top:12px">
          <button class="primary f-save">Save</button>
          <button class="f-check">Check again</button>
          <button class="danger f-remove">Remove inbox</button>
        </div>`;
      $('.f-save', box).onclick = (e) => busy(e.currentTarget, 'Saving…', async () => {
        await api('PATCH', `/inboxes/${i.id}`, { from_name: $('.f-name', box).value, signature: $('.f-sig', box).value, daily_limit: $('.f-limit', box).value, warmup: $('.f-warm', box).checked });
        toast('Saved.');
        router();
      });
      $('.f-check', box).onclick = (e) => busy(e.currentTarget, 'Checking…', async () => { await api('POST', `/inboxes/${i.id}/check`); router(); });
      $('.f-remove', box).onclick = (e) => {
        if (!confirm(`Remove ${i.email}? Campaigns stop sending from it.`)) return;
        busy(e.currentTarget, 'Removing…', async () => { await api('DELETE', `/inboxes/${i.id}`); router(); });
      };
    };
  });
}

const HELP = {
  gmail: `<ol class="small muted" style="padding-left:20px;margin:0 0 18px">
      <li>Turn on 2-Step Verification for your Google account.</li>
      <li>Open <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">myaccount.google.com/apppasswords</a>, type "Coldmail" and press Create.</li>
      <li>Copy the 16-letter password into the box below.</li></ol>`,
  outlook: `<p class="small muted">Outlook.com and most Microsoft 365 accounts only allow "Sign in with Microsoft". If your company allows app passwords, create one at <a href="https://account.microsoft.com/security" target="_blank" rel="noopener noreferrer">account.microsoft.com/security</a>.</p>`,
  smtp: `<p class="small muted">Your email provider lists these settings in its help pages, usually under "IMAP" or "email client setup".</p>`,
};

async function viewAddInbox() {
  const o = status.oauth;
  app.innerHTML = `
    <p><a href="#/inboxes">Inboxes</a></p>
    <h1>Connect an inbox</h1>
    <p class="lead">Coldmail sends from your own email account and reads the replies.</p>
    <div class="choices three" id="kind">
      <label class="choice"><input type="radio" name="kind" value="gmail" checked><b>Gmail</b><span>Gmail or Google Workspace</span></label>
      <label class="choice"><input type="radio" name="kind" value="outlook"><b>Outlook</b><span>Outlook.com or Microsoft 365</span></label>
      <label class="choice"><input type="radio" name="kind" value="smtp"><b>Other</b><span>Any email with IMAP and SMTP</span></label>
    </div>
    <div class="panel" id="form"></div>`;

  const render = () => {
    const kind = $('input[name=kind]:checked').value;
    const signIn = (kind === 'gmail' && o.google) || (kind === 'outlook' && o.microsoft);
    const provider = kind === 'gmail' ? 'google' : 'microsoft';
    $('#form').innerHTML = `
      ${signIn ? `<a class="btn primary big" href="/oauth/${provider}/start">Sign in with ${kind === 'gmail' ? 'Google' : 'Microsoft'}</a><hr><details><summary>Use an app password instead</summary><div style="margin-top:16px">` : ''}
      ${HELP[kind]}
      <div class="cols">
        <label class="field"><span>Your name</span><input type="text" id="from_name" autocomplete="name" placeholder="Jane Smith"><small>Shown as the sender.</small></label>
        <label class="field"><span>Email address</span><input type="email" id="email" autocomplete="email" placeholder="jane@yourcompany.com"></label>
      </div>
      <label class="field"><span>${kind === 'smtp' ? 'Password' : 'App password'}</span><input type="password" id="password" autocomplete="off"></label>
      ${kind === 'smtp' ? `
        <div class="cols">
          <label class="field"><span>SMTP server (sending)</span><input type="text" id="smtp_host" placeholder="smtp.example.com"></label>
          <label class="field"><span>SMTP port</span><input type="number" id="smtp_port" value="465"></label>
          <label class="field"><span>IMAP server (reading)</span><input type="text" id="imap_host" placeholder="imap.example.com"></label>
          <label class="field"><span>IMAP port</span><input type="number" id="imap_port" value="993"></label>
        </div>
        <label class="field"><span>Username</span><input type="text" id="username" placeholder="Leave empty if it's your email address"></label>` : ''}
      <button class="primary" id="connect">Connect</button>
      ${signIn ? '</div></details>' : ''}`;
    $('#connect').onclick = (e) => busy(e.currentTarget, 'Testing the connection…', async () => {
      const v = (id) => $(`#${id}`)?.value;
      await api('POST', '/inboxes', {
        preset: kind === 'smtp' ? null : kind, from_name: v('from_name'), email: v('email'), password: v('password'),
        smtp_host: v('smtp_host'), smtp_port: v('smtp_port'), imap_host: v('imap_host'), imap_port: v('imap_port'), username: v('username'),
      });
      toast('Inbox connected.');
      go('/inboxes');
    });
  };
  $('#kind').onchange = render;
  render();
}

// ---------- settings ----------

async function viewSettings() {
  const ai = status.ai;
  app.innerHTML = `
    <h1>Settings</h1>
    <p class="lead">How Claude runs.</p>
    <div class="panel">
      <div class="choices two" id="mode">
        <label class="choice"><input type="radio" name="ai" value="claude-code" ${ai.mode === 'claude-code' ? 'checked' : ''}>
          <b>Claude Code on this computer</b><span>Uses your Claude subscription, so there is nothing extra to pay. Needs Claude Code installed and logged in.</span></label>
        <label class="choice"><input type="radio" name="ai" value="api" ${ai.mode === 'api' ? 'checked' : ''}>
          <b>Claude API key</b><span>For running on a server. You pay Anthropic for what you use.</span></label>
      </div>
      <div id="key-wrap">
        <label class="field"><span>API key</span><input type="password" id="key" placeholder="${status.hasApiKey ? 'Saved. Paste a new one to replace it.' : 'sk-ant-...'}" autocomplete="off">
          <small>Create one at <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer">console.anthropic.com</a>.</small></label>
      </div>
      <div id="cc-help">
        ${ai.mode === 'claude-code' && !ai.ready ? `<div class="notice warn">Claude Code was not found. Install it from <a href="https://claude.com/claude-code" target="_blank" rel="noopener noreferrer">claude.com/claude-code</a>, open a terminal, type <code>claude</code> and log in once. Then restart Coldmail.</div>` : ''}
      </div>
      <p class="muted small" id="state">${ai.ready ? 'Ready.' : 'Not ready yet.'} ${esc(ai.detail)}</p>
      <div class="actions"><button class="primary" id="save">Save</button><button id="test">Test Claude</button></div>
      <p id="answer" class="muted" style="margin-top:14px"></p>
    </div>`;
  const sync = () => { $('#key-wrap').hidden = $('input[name=ai]:checked').value !== 'api'; };
  $('#mode').onchange = sync;
  sync();
  $('#save').onclick = (e) => busy(e.currentTarget, 'Saving…', async () => {
    await api('POST', '/settings', { ai_mode: $('input[name=ai]:checked').value, api_key: $('#key').value });
    toast('Saved.');
    router();
  });
  $('#test').onclick = (e) => busy(e.currentTarget, 'Asking Claude…', async () => {
    const r = await api('POST', '/ai/test');
    $('#answer').textContent = `Claude says: ${r.answer}`;
  });
}
