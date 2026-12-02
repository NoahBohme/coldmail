// Fill {{first_name}} / {{company|your team}} placeholders from a lead.
export function render(text, lead) {
  const extra = JSON.parse(lead.extra || '{}');
  const values = { ...extra, ...lead };
  return String(text || '').replace(/\{\{\s*([\w ]+?)\s*(?:\|([^}]*))?\}\}/g, (_, key, fallback) => {
    const k = key.trim().toLowerCase().replace(/\s+/g, '_');
    const v = values[k] ?? values[key.trim()];
    return v ? String(v) : (fallback ?? '').trim();
  });
}

// A small, forgiving CSV parser (quotes, commas or semicolons, CRLF).
export function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim()));
}

const HEADER_ALIASES = {
  email: ['email', 'e-mail', 'email address', 'mail', 'work email', 'emailaddress'],
  first_name: ['first name', 'firstname', 'first', 'given name', 'fornavn'],
  last_name: ['last name', 'lastname', 'last', 'surname', 'family name', 'efternavn'],
  name: ['name', 'full name', 'fullname', 'contact', 'contact name', 'navn'],
  company: ['company', 'company name', 'organization', 'organisation', 'business', 'firma', 'virksomhed'],
  title: ['title', 'job title', 'position', 'role', 'stilling'],
  website: ['website', 'url', 'domain', 'web', 'site', 'company website', 'hjemmeside'],
  notes: ['notes', 'note', 'comment', 'description'],
};

export const EMAIL_RE = /^[^\s@<>()"',;]+@[^\s@<>()"',;]+\.[a-z]{2,}$/i;

// Turn CSV rows into leads. Unknown columns are kept and usable as {{column_name}}.
export function rowsToLeads(rows) {
  const [header, ...body] = rows;
  const keys = header.map((h) => {
    const n = h.trim().toLowerCase().replace(/[_-]+/g, ' ');
    for (const [key, aliases] of Object.entries(HEADER_ALIASES)) if (aliases.includes(n)) return key;
    return n.replace(/\s+/g, '_') || null;
  });
  // No header row? Then look for the column that holds emails.
  const hasEmailHeader = keys.includes('email');
  const emailCol = hasEmailHeader ? keys.indexOf('email') : header.findIndex((h) => EMAIL_RE.test(h.trim()));
  if (emailCol < 0) return { leads: [], skipped: rows.length, error: 'No email column found. Make sure one column is called "email".' };
  const dataRows = hasEmailHeader ? body : rows;

  const leads = [];
  let skipped = 0;
  for (const r of dataRows) {
    const email = (r[emailCol] || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) { skipped++; continue; }
    const lead = { email, first_name: '', last_name: '', company: '', title: '', website: '', notes: '', extra: {} };
    if (hasEmailHeader) {
      keys.forEach((k, i) => {
        const v = (r[i] || '').trim();
        if (!k || k === 'email' || !v) return;
        if (k === 'name') {
          const [first, ...rest] = v.split(/\s+/);
          lead.first_name ||= first;
          lead.last_name ||= rest.join(' ');
        } else if (k in lead && k !== 'extra') lead[k] = v;
        else lead.extra[k] = v;
      });
    }
    leads.push(lead);
  }
  return { leads, skipped };
}

export function htmlToText(html) {
  return String(html || '')
    .replace(/<(br|\/p|\/div|\/li|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Cut the quoted older conversation off a reply so the list stays readable.
export function stripQuoted(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  for (const line of lines) {
    if (/^On .+wrote:\s*$/i.test(line) || /^Den .+skrev.*:\s*$/i.test(line) || /^-{2,}\s*Original Message/i.test(line) || /^From: .+/i.test(line) && out.length) break;
    if (/^>/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n').trim() || String(text || '').trim();
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
