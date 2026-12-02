# Coldmail

**Cold email that Claude Code writes for you. Free, open source, and it runs on your own computer.**

Coldmail finds leads (or you upload your own), writes the emails, sends them slowly from your own inboxes, and collects every reply in one place. It uses the **Claude Code** already on your computer, so it runs on your Claude subscription. You don't buy any API tokens.

It does one thing and nothing else. It's not a CRM and there's no "advanced" tab.

![Campaigns](docs/campaigns.png)

---

## What it does

- **Find leads with Claude.** Describe who you want to reach ("independent dental clinics in Manchester"). Claude searches the web and brings back real businesses with a published email address and a link to where it found it. You can watch each search and page visit as it happens, close the page and come back later (every search is listed under Leads), then tick the ones you want to keep.
- **Or upload a spreadsheet.** Any CSV file with an `email` column works. Other columns (name, company, city, and so on) can be used in your emails.
- **Add leads any time.** Create a campaign first and add leads later, or keep adding new leads to a running campaign. Nobody gets the same campaign twice.
- **Three ways to write**, picked per campaign:
  1. **Claude writes each email.** Every lead gets a different, personal email. Claude can visit each lead's website first.
  2. **Claude writes a template.** One email with blanks like `{{first_name}}`, which you can edit.
  3. **You write it yourself.**
- **Send from several inboxes.** Gmail, Outlook, or any email account with IMAP and SMTP. Coldmail spreads the sending across your inboxes, sends a few minutes apart during the hours you choose, and can send one follow-up to people who don't reply.
- **Inbox warmth.** Each inbox gets a 0 to 100 score with a plain checklist: SPF, DKIM, DMARC, bounces, replies, and whether warm-up emails land in the inbox or in spam. New inboxes start with a low daily limit that rises over time. With two or more inboxes, they send each other a few normal-looking emails a day, and Coldmail moves any that land in spam back to the inbox.
- **All replies in one place.** Replies from every inbox are collected on one page. You can answer from there, or ask Claude to write a draft.
- **Stops by itself.** When someone replies, bounces or asks to unsubscribe, they don't get any more emails from any campaign.

| Write | Inboxes | Replies |
|---|---|---|
| ![New campaign](docs/new-campaign.png) | ![Inboxes](docs/inboxes.png) | ![Replies](docs/replies.png) |

---

## Install it on your computer (about 10 minutes)

You need a **Mac, Windows or Linux** computer and a **Claude subscription** (Pro or Max). There's nothing else to install: Coldmail fetches what it needs on the first start.

### 1. Install Claude Code and log in

Follow the steps at **[claude.com/claude-code](https://claude.com/claude-code)**. When it's installed, open a terminal:

- **Mac:** press `Cmd + Space`, type `Terminal`, press Enter.
- **Windows:** press the Windows key, type `PowerShell`, press Enter.

Type `claude`, press Enter, and log in with your Claude account. You only do this once. Then close the terminal.

### 2. Download Coldmail

At the top of this page, click the green **Code** button, then **Download ZIP**. Unzip it somewhere you'll find it again, such as your Documents folder.

### 3. Start it

Open the unzipped folder and double-click:

- **Mac:** `start.command`. The first time, macOS may say it can't verify the developer. If it does, right-click the file, choose **Open**, then click **Open** again.
- **Windows:** `start.bat`. If Windows shows "Windows protected your PC", click **More info**, then **Run anyway**.
- **Linux:** run `./start.sh`.

The first start takes a minute or two while it sets itself up. Coldmail runs on Node.js 22.13 or newer; if your computer has an older Node.js (or none), it downloads its own copy into a hidden `.node` folder inside the Coldmail folder. Nothing is installed on the rest of your computer. Then Coldmail opens in your browser at **http://localhost:4747**.

**Keep the window that opened running while you send.** Coldmail only sends and checks for replies while it's running and your computer is awake. Close the window to stop it.

### 4. Follow the three steps on screen

1. **Connect an inbox** (see below).
2. **Add leads.** Upload a spreadsheet, or let Claude find some.
3. **Start a campaign.**

---

## Connecting your email

### Gmail and Google Workspace

Gmail needs an **app password**, which is a separate password just for Coldmail:

1. Turn on [2-Step Verification](https://myaccount.google.com/signinoptions/two-step-verification) for your Google account.
2. Open [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords), type "Coldmail" and click **Create**.
3. Paste the 16-letter password into Coldmail.

### Outlook and Microsoft 365

Microsoft has switched off app passwords for most accounts. For Outlook.com and most company accounts you need the **Sign in with Microsoft** button (see [Sign in with Google or Microsoft](#optional-sign-in-with-google-or-microsoft) below). If your company still allows app passwords, you can use one like with Gmail.

### Any other email (IMAP and SMTP)

Choose **Other** and enter the server addresses. Your email provider lists them in its help pages, usually under "IMAP settings" or "email client setup". The usual ports are 465 for SMTP and 993 for IMAP.

> **Tip:** don't send cold email from your main address. Buy a second domain (for example `getyourcompany.com` if you own `yourcompany.com`), set up one or two inboxes on it, and let them warm up for a couple of weeks before sending a lot.

---

## Lead spreadsheets

Save the sheet as CSV (in Excel: *File > Save As > CSV*; in Google Sheets: *File > Download > CSV*). One column must be called **email**. These columns are recognised automatically:

| Column | Also accepted |
|---|---|
| `email` | e-mail, email address |
| `first name` | firstname, first |
| `last name` | lastname, surname |
| `name` | full name (split into first and last) |
| `company` | company name, organization |
| `title` | job title, role |
| `website` | url, domain |

Any other column can be used in a template too. A column called `city` becomes `{{city}}`. Write `{{first_name|there}}` to use "there" when a name is missing.

---

## Run it on a server instead (with the Claude API)

If you want Coldmail to keep sending while your laptop is closed, run it on a server. A server usually doesn't have Claude Code logged in, so it uses a **Claude API key**, and you pay Anthropic for what it uses.

With Docker:

```bash
git clone https://github.com/NoahBohme/coldmail.git
cd coldmail
cp .env.example .env
# Edit .env and set at least:
#   PASSWORD=a-long-password
#   ANTHROPIC_API_KEY=sk-ant-...
#   BASE_URL=https://coldmail.yourdomain.com
docker compose up -d
```

Without Docker (Node.js 22.13 or newer):

```bash
git clone https://github.com/NoahBohme/coldmail.git
cd coldmail
npm install --omit=dev
cp .env.example .env   # set HOST=0.0.0.0, PASSWORD and ANTHROPIC_API_KEY
npm start
```

Put it behind HTTPS (Caddy, nginx, or a Cloudflare tunnel). Coldmail won't start on a public address without a `PASSWORD`, so nobody else can use your inboxes.

You can switch between Claude Code and an API key at any time under **Settings**. The API uses `claude-opus-5-5` by default; set `CLAUDE_API_MODEL` in `.env` to use a different model.

---

## Optional: Sign in with Google or Microsoft

These buttons are optional. App passwords work fine for Gmail. To turn the buttons on, create your own OAuth app and put its keys in `.env`.

**Google**

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable the **Gmail API**.
2. Set up the OAuth consent screen and add yourself as a test user.
3. Create an **OAuth client ID** of type *Web application* with this redirect URI: `http://localhost:4747/oauth/google/callback` (or your `BASE_URL` + `/oauth/google/callback`).
4. Add `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` to `.env` and restart.

**Microsoft**

1. In [Azure Portal > App registrations](https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade), create a new registration for *accounts in any organizational directory and personal Microsoft accounts*.
2. Add a *Web* redirect URI: `http://localhost:4747/oauth/microsoft/callback`.
3. Under *API permissions*, add `IMAP.AccessAsUser.All`, `SMTP.Send` and `offline_access` (Office 365 Exchange Online / Microsoft Graph).
4. Create a client secret, then add `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET` to `.env` and restart.

---

## Questions

**Does it cost anything?**
Coldmail is free. On your own computer it uses your Claude subscription through Claude Code, so there's nothing extra to pay. Long lead searches count toward your normal Claude usage limits. With an API key you pay Anthropic per use.

**Where is my data?**
In a folder called `.coldmail` in your home folder. That includes your leads, campaigns, replies, and the inbox passwords you entered, which are stored on your computer only. Downloading a new version of Coldmail doesn't touch it. To start over, delete that folder.

**How do I update?**
Download the new ZIP and start it the same way. Your data stays where it is. If you used `git clone`, run `git pull`.

**Does it track opens or clicks?**
No. Tracking pixels and rewritten links are a common reason cold emails land in spam. Coldmail sends plain text and counts what matters: replies.

**How many emails can I send?**
A new inbox starts at 5 a day and goes up by 3 a day, up to the limit you set (30 by default). For more volume, add more inboxes rather than raising the limit. 30 to 50 a day per inbox is a safe maximum.

**Is cold email legal?**
In most places, yes, when you email businesses about something relevant to them, say who you are, and stop when asked. Coldmail adds an unsubscribe header and automatically stops emailing anyone who replies "unsubscribe" or "stop". The rules differ by country (CAN-SPAM in the US, GDPR and PECR in the EU and UK), so check what applies to you. Don't email people who haven't published their address.

**Claude Code was not found**
Open a terminal, type `claude` and make sure it starts and that you're logged in. If it's installed somewhere unusual, set `CLAUDE_PATH` in `.env` to the full path of the `claude` command.

---

## For developers

Plain Node.js with no build step: Express, SQLite (`node:sqlite`, built into Node), Nodemailer, ImapFlow, and a vanilla JavaScript front end.

```
server.js          start-up, optional password
src/ai.js          runs Claude Code (claude -p) or the Claude API
src/prompts.js     everything Claude is asked
src/worker.js      the loop: write drafts, send, read replies, warm up
src/mail.js        SMTP, IMAP, OAuth
src/warmth.js      warmth score, DNS checks, daily limits
src/routes.js      JSON API
public/            the web page
```

In Claude Code mode, each call is a lean `claude -p` with its own system prompt, no MCP servers and no personal settings. Lead finding and website research are allowed to use only `WebSearch` and `WebFetch`.

Pull requests are welcome, especially ones that make it simpler.

## License

MIT
