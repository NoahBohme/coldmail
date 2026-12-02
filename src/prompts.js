// Everything we ask Claude, in one place.
import { askJSON } from './ai.js';

const STYLE = `How a good cold email reads:
- Plain text. 50-120 words. Short paragraphs, no bullet lists, no bold, no emojis.
- Written like one busy person to another. No "I hope this finds you well", no "I came across", no buzzwords, no flattery.
- Open with something about them, not about you. Then one sentence on what you offer and why it matters to them. End with one easy question.
- Subject: 2-6 words, lower case is fine, no clickbait, no exclamation marks.
- Never invent facts about the person or company. If you know little, keep it general rather than make things up.
- Do not add a signature or sign-off name; it is added automatically. A short closing like "Thanks," on its own is fine but not required.`;

export const VARIABLES = ['first_name', 'last_name', 'company', 'title', 'website'];

function describeLead(lead) {
  const extra = JSON.parse(lead.extra || '{}');
  const fields = {
    first_name: lead.first_name, last_name: lead.last_name, email: lead.email,
    company: lead.company, title: lead.title, website: lead.website, notes: lead.notes, ...extra,
  };
  return Object.entries(fields).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n');
}

export async function writeEmails(campaign, leads, sender) {
  const research = !!campaign.research;
  const system = `You write personal cold emails for a small business owner. You write in the same language the sender uses in their description.\n\n${STYLE}`;
  const prompt = `The sender: ${sender.from_name || sender.email}

What they offer and what they want (in their own words):
"""
${campaign.about}
"""

Write one first email${campaign.followup ? ' and one short follow-up (2-3 sentences, sent as a reply in the same thread if they do not answer, so no subject)' : ''} for each of these ${leads.length} people.
${research ? '\nBefore writing, open each person\'s website (only the website given) and find one specific, true detail to mention. If there is no website or it does not load, write without it.\n' : ''}
${leads.map((l) => `--- lead_id ${l.id}\n${describeLead(l)}`).join('\n\n')}

Answer with JSON only, no other text:
{"emails": [{"lead_id": 123, "subject": "...", "body": "..."${campaign.followup ? ', "followup": "..."' : ''}}]}`;

  const out = await askJSON({ system, prompt, web: research });
  return Array.isArray(out) ? out : out.emails || [];
}

export async function writeTemplate(about, followup) {
  const system = `You write cold email templates for a small business owner. You write in the same language the sender uses.\n\n${STYLE}`;
  const prompt = `What the sender offers and what they want (in their own words):
"""
${about}
"""

Write a reusable template. You can use these placeholders, which are filled in for every lead: {{first_name}}, {{company}}, {{title}}, {{website}}. Use {{first_name|there}} style to give a fallback when the value may be missing. Use at most 2-3 placeholders; it should still read naturally.
${followup ? 'Also write one short follow-up (2-3 sentences), sent as a reply in the same thread if they do not answer.' : ''}

Answer with JSON only:
{"subject": "...", "body": "..."${followup ? ', "followup": "..."' : ''}}`;
  return askJSON({ system, prompt });
}

export async function findLeads(description, count, onProgress) {
  const system = `You are a careful lead researcher. You find real businesses and people on the public web and their real, publicly listed business email addresses.

Rules:
- Only include an email address you actually saw on a page you visited (the company's own site, a public directory, a public profile). Never guess or construct an email from a pattern.
- Prefer a named person's email. A general company address (info@, contact@, hello@) is acceptable when no personal one is listed.
- Every lead must have an email. Skip anyone without one.
- No duplicates. No made-up data. If you find fewer than asked, return fewer.`;
  const prompt = `Find up to ${count} leads matching this description:
"""
${description}
"""

Search the web, visit the websites, and collect them. When done, answer with JSON only:
{"leads": [{"email": "", "first_name": "", "last_name": "", "company": "", "title": "", "website": "", "notes": "one short line on why they fit", "source": "the URL where you found the email"}]}`;
  const out = await askJSON({ system, prompt, web: true, onProgress });
  return (Array.isArray(out) ? out : out.leads || []).filter((l) => l && typeof l.email === 'string' && l.email.includes('@'));
}

export async function suggestReply(thread, about, sender) {
  const system = `You help a small business owner answer replies to their cold emails. Write in the language of the conversation. Short, friendly, plain text, no signature. Move the conversation one step forward (answer their question, suggest a time, or thank them and close politely if they said no).`;
  const prompt = `What the sender offers:
"""
${about || '(not given)'}
"""
The sender's name: ${sender.from_name || sender.email}

The conversation so far, oldest first:
${thread.map((m) => `--- ${m.direction === 'out' ? 'SENDER' : 'THEM'} (${new Date(m.date).toISOString().slice(0, 10)})\n${(m.body || '').slice(0, 3000)}`).join('\n\n')}

Answer with JSON only: {"body": "..."}`;
  return askJSON({ system, prompt });
}
