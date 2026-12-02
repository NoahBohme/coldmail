// Connecting inboxes, sending, and reading new mail.
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { get, run, now } from './db.js';

// ---------- presets ----------

export const PRESETS = {
  gmail: { imap_host: 'imap.gmail.com', imap_port: 993, imap_secure: 1, smtp_host: 'smtp.gmail.com', smtp_port: 465, smtp_secure: 1 },
  outlook: { imap_host: 'outlook.office365.com', imap_port: 993, imap_secure: 1, smtp_host: 'smtp.office365.com', smtp_port: 587, smtp_secure: 0 },
};

// ---------- OAuth (Sign in with Google / Microsoft) ----------

const OAUTH = {
  google: {
    clientId: () => process.env.GOOGLE_CLIENT_ID,
    clientSecret: () => process.env.GOOGLE_CLIENT_SECRET,
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email https://mail.google.com/',
    extra: { access_type: 'offline', prompt: 'consent' },
    servers: PRESETS.gmail,
  },
  microsoft: {
    clientId: () => process.env.MICROSOFT_CLIENT_ID,
    clientSecret: () => process.env.MICROSOFT_CLIENT_SECRET,
    authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'openid email offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send',
    extra: { response_mode: 'query', prompt: 'select_account' },
    servers: PRESETS.outlook,
  },
};

export function oauthAvailable() {
  return { google: !!OAUTH.google.clientId(), microsoft: !!OAUTH.microsoft.clientId() };
}

const pendingStates = new Map();

export function oauthStartUrl(provider, redirectUri) {
  const p = OAUTH[provider];
  if (!p?.clientId()) throw new Error(`Sign-in with ${provider} is not set up. See the README.`);
  const state = crypto.randomBytes(16).toString('hex');
  pendingStates.set(state, { provider, at: now() });
  const params = new URLSearchParams({
    client_id: p.clientId(), redirect_uri: redirectUri, response_type: 'code', scope: p.scope, state, ...p.extra,
  });
  return `${p.authUrl}?${params}`;
}

async function tokenRequest(provider, body) {
  const p = OAUTH[provider];
  const params = new URLSearchParams({ client_id: p.clientId(), ...body });
  if (p.clientSecret()) params.set('client_secret', p.clientSecret());
  const res = await fetch(p.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: params });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error_description || data.error || 'Sign-in failed');
  return data;
}

export async function oauthFinish(provider, code, state, redirectUri) {
  const pending = pendingStates.get(state);
  pendingStates.delete(state);
  if (!pending || pending.provider !== provider) throw new Error('This sign-in link expired. Please try again.');
  const tokens = await tokenRequest(provider, { code, redirect_uri: redirectUri, grant_type: 'authorization_code' });
  const claims = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url').toString());
  const email = (claims.email || claims.preferred_username || '').toLowerCase();
  if (!email) throw new Error('Could not read the email address of this account.');
  return {
    kind: provider, email, from_name: claims.name || '', username: email,
    oauth_refresh: tokens.refresh_token, oauth_access: tokens.access_token,
    oauth_expires: now() + (tokens.expires_in - 60) * 1000,
    ...OAUTH[provider].servers,
  };
}

async function accessToken(inbox) {
  if (inbox.oauth_access && inbox.oauth_expires > now()) return inbox.oauth_access;
  const tokens = await tokenRequest(inbox.kind, { refresh_token: inbox.oauth_refresh, grant_type: 'refresh_token' });
  inbox.oauth_access = tokens.access_token;
  inbox.oauth_expires = now() + (tokens.expires_in - 60) * 1000;
  if (tokens.refresh_token) inbox.oauth_refresh = tokens.refresh_token;
  if (inbox.id) run('UPDATE inboxes SET oauth_access=?, oauth_expires=?, oauth_refresh=? WHERE id=?', inbox.oauth_access, inbox.oauth_expires, inbox.oauth_refresh, inbox.id);
  return inbox.oauth_access;
}

// ---------- connections ----------

async function smtpTransport(inbox) {
  const auth = inbox.oauth_refresh
    ? { type: 'OAuth2', user: inbox.username || inbox.email, accessToken: await accessToken(inbox) }
    : { user: inbox.username || inbox.email, pass: inbox.password };
  return nodemailer.createTransport({
    host: inbox.smtp_host, port: inbox.smtp_port, secure: !!inbox.smtp_secure, auth,
    connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 60_000,
  });
}

async function imapClient(inbox) {
  const auth = inbox.oauth_refresh
    ? { user: inbox.username || inbox.email, accessToken: await accessToken(inbox) }
    : { user: inbox.username || inbox.email, pass: inbox.password };
  const client = new ImapFlow({ host: inbox.imap_host, port: inbox.imap_port, secure: !!inbox.imap_secure, auth, logger: false, emitLogs: false });
  client.on('error', () => {}); // connection drops are handled where the client is used
  await client.connect();
  return client;
}

function friendlyError(e, what) {
  const msg = String(e?.response || e?.message || e);
  if (/auth|credentials|login|535|534|password|AUTHENTICATIONFAILED/i.test(msg)) {
    return `${what}: the email or password was not accepted. For Gmail and Outlook you need an app password (see the help link), not your normal password.`;
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return `${what}: the server address was not found. Check the host name.`;
  if (/ECONNREFUSED|ETIMEDOUT|timeout/i.test(msg)) return `${what}: could not reach the server. Check the host and port.`;
  return `${what}: ${msg}`;
}

export async function testInbox(inbox) {
  try {
    const t = await smtpTransport(inbox);
    await t.verify();
    t.close();
  } catch (e) {
    throw new Error(friendlyError(e, 'Sending (SMTP)'));
  }
  try {
    const c = await imapClient(inbox);
    await c.logout();
  } catch (e) {
    throw new Error(friendlyError(e, 'Reading (IMAP)'));
  }
}

// ---------- sending ----------

export function newMessageId(email) {
  return `<${crypto.randomUUID()}@${email.split('@')[1] || 'coldmail.local'}>`;
}

export async function sendMail(inbox, { to, subject, text, inReplyTo, references, headers = {}, messageId }) {
  messageId ||= newMessageId(inbox.email);
  const transport = await smtpTransport(inbox);
  const signature = (inbox.signature || '').trim();
  const fullText = signature ? `${text.trim()}\n\n${signature}` : text.trim();
  const mail = {
    from: inbox.from_name ? { name: inbox.from_name, address: inbox.email } : inbox.email,
    to, subject, text: fullText, messageId,
    inReplyTo, references,
    headers: { 'List-Unsubscribe': `<mailto:${inbox.email}?subject=unsubscribe>`, ...headers },
  };
  try {
    await transport.sendMail(mail);
  } catch (e) {
    throw new Error(friendlyError(e, 'Sending failed'));
  } finally {
    transport.close();
  }
  // Gmail and Outlook keep a copy in Sent by themselves; other providers need it put there.
  if (inbox.kind === 'smtp' && !/gmail|office365|outlook/.test(inbox.smtp_host)) {
    appendToSent(inbox, mail).catch(() => {});
  }
  return { messageId, text: fullText };
}

async function appendToSent(inbox, mail) {
  const raw = await new Promise((resolve, reject) => {
    nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail(mail, (err, info) => (err ? reject(err) : resolve(info.message)));
  });
  const client = await imapClient(inbox);
  try {
    const boxes = await client.list();
    const sent = boxes.find((b) => b.specialUse === '\\Sent') || boxes.find((b) => /^(sent|sent items|sent messages)$/i.test(b.name));
    if (sent) await client.append(sent.path, raw, ['\\Seen']);
  } finally {
    await client.logout().catch(() => {});
  }
}

// ---------- reading ----------

// Fetch messages that arrived since the last sync. Calls onMessage(parsed) for each,
// and pulls our own warm-up emails out of the spam folder.
export async function syncInbox(inbox, { onMessage, onWarmupInSpam }) {
  const client = await imapClient(inbox);
  try {
    const lock = await client.getMailboxLock('INBOX');
    const toMarkSeen = [];
    try {
      const box = client.mailbox;
      const validity = String(box.uidValidity);
      let uids;
      if (!inbox.last_uid || inbox.uid_validity !== validity) {
        uids = await client.search({ since: new Date((inbox.created_at || now()) - 86_400_000) }, { uid: true });
      } else {
        uids = (await client.search({ uid: `${inbox.last_uid + 1}:*` }, { uid: true })).filter((u) => u > inbox.last_uid);
      }
      let maxUid = inbox.uid_validity === validity ? inbox.last_uid : 0;
      if (uids.length) {
        const fetched = [];
        for await (const msg of client.fetch(uids.join(','), { uid: true, source: true, size: true }, { uid: true })) {
          maxUid = Math.max(maxUid, msg.uid);
          if (msg.size > 5_000_000) continue;
          fetched.push(msg);
        }
        for (const msg of fetched) {
          const parsed = await simpleParser(msg.source);
          const result = await onMessage(parsed);
          if (result === 'seen') toMarkSeen.push(msg.uid);
        }
        if (toMarkSeen.length) await client.messageFlagsAdd(toMarkSeen.join(','), ['\\Seen'], { uid: true });
      }
      run('UPDATE inboxes SET last_uid=?, uid_validity=?, last_sync_at=?, last_error=NULL WHERE id=?', maxUid, validity, now(), inbox.id);
    } finally {
      lock.release();
    }

    // Warm-up emails that landed in spam: note it and move them to the inbox.
    const boxes = await client.list();
    const junk = boxes.find((b) => b.specialUse === '\\Junk') || boxes.find((b) => /^(spam|junk|junk e-?mail|bulk mail)$/i.test(b.name));
    if (junk) {
      const jl = await client.getMailboxLock(junk.path);
      try {
        const uids = await client.search({ since: new Date(now() - 3 * 86_400_000) }, { uid: true });
        const rescue = [];
        if (uids.length) {
          for await (const msg of client.fetch(uids.join(','), { uid: true, headers: ['x-coldmail-warmup'] }, { uid: true })) {
            const m = /x-coldmail-warmup:\s*(\S+)/i.exec(msg.headers?.toString() || '');
            if (m) { rescue.push(msg.uid); onWarmupInSpam(m[1]); }
          }
        }
        if (rescue.length) await client.messageMove(rescue.join(','), 'INBOX', { uid: true });
      } finally {
        jl.release();
      }
    }
  } finally {
    await client.logout().catch(() => {});
  }
}
