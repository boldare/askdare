# askdare starter

A minimal Next.js app with an [askdare](https://www.npmjs.com/package/@boldare/askdare) chat: one bot, one route and one script tag. It is exactly what `npx @boldare/askdare init` adds to a fresh `create-next-app`.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fboldare%2Faskdare%2Ftree%2Fmain%2Fexamples%2Fstarter&project-name=askdare-chat&repository-name=askdare-chat&env=OPENAI_API_KEY%2CCHAT_SECRET%2CASKDARE_MODEL%2CASKDARE_INSTRUCTIONS%2CASKDARE_GREETING&envDefaults=%7B%22ASKDARE_MODEL%22%3A%22gpt-6-luna%22%2C%22ASKDARE_INSTRUCTIONS%22%3A%22You%20are%20the%20assistant%20on%20our%20website.%20Answer%20briefly%20and%20politely.%20If%20you%20do%20not%20know%20something%2C%20say%20so.%22%2C%22ASKDARE_GREETING%22%3A%22Hi%21%20How%20can%20I%20help%3F%22%7D&envDescription=OPENAI_API_KEY%3A%20a%20key%20from%20a%20dedicated%20OpenAI%20project%20with%20a%20hard%20spend%20limit.%20CHAT_SECRET%3A%20at%20least%2032%20random%20characters%3B%20askdare.vercel.app%2Fdeploy%20makes%20one%20for%20you.%20ASKDARE_MODEL%3A%20a%20current%20OpenAI%20model%20your%20project%20may%20use.%20ASKDARE_INSTRUCTIONS%3A%20what%20the%20bot%20does%20and%20how%20it%20answers.%20ASKDARE_GREETING%3A%20the%20first%20message%20in%20the%20chat.&envLink=https%3A%2F%2Faskdare.vercel.app%2Fdeploy)

The button copies this starter into a new repository on your Git account and deploys it to Vercel. It asks for the three variables in [Start](#start), and for the bot's instructions and greeting. Heroku works from your own copy; see [Deploy](#deploy).

## Start

1. Create the app:

   ```bash
   npx create-next-app --example https://github.com/boldare/askdare/tree/main/examples/starter my-chat
   ```

2. Copy `.env.example` to `.env.local` and fill it in:
   - `OPENAI_API_KEY`: a key from a dedicated OpenAI project with a hard spend limit.
   - `CHAT_SECRET`: at least 32 random characters. The command in `.env.example` generates one.
   - `ASKDARE_MODEL`: a current OpenAI model your project may use.
   - Optional: `ASKDARE_INSTRUCTIONS`, `ASKDARE_GREETING` and `ASKDARE_ALLOWED_ORIGINS` replace the bot's defaults in `askdare.config.ts`.
3. Run `npm run dev` and open <http://localhost:3000>. The chat button is in the bottom-right corner.
4. In a second terminal, check the setup:

   ```bash
   npx @boldare/askdare doctor
   ```

## What is where

| File | What it does |
| --- | --- |
| `askdare.config.ts` | The bot: model, instructions, the sites that may embed it, its look. `ASKDARE_INSTRUCTIONS` and `ASKDARE_GREETING` win over its defaults where they are set, as after a one-click deploy. |
| `app/api/chat/[...path]/route.ts` | The chat's API, script and iframe. `maxDuration` must stay a literal in this file. |
| `app/layout.tsx` | Loads the chat on every page with `next/script`. |
| `AGENTS.md` | Points AI coding agents to the askdare docs that match the installed version. |
| `app.json`, `Procfile` | Deploy metadata for Heroku. `init` doesn't add them; delete them if you don't use Heroku. |

The guides are in `node_modules/@boldare/askdare/docs/`: knowledge base, tools, attachments, voice input, styling, themes, the chat inside your page (React), answer ratings, observability, identity, deployment and going public.

## Deploy

**Vercel:** import your copy of the repository, or use the button at the top for a new one. The variables go under **Settings → Environment Variables**, for Production and for Preview (the button sets them for you). Without `ASKDARE_MODEL` the build fails.

**Heroku:** `app.json` and `Procfile` set the app up. Push your copy to GitHub, then open `https://www.heroku.com/deploy?template=https://github.com/<you>/<repo>`. Heroku asks for `OPENAI_API_KEY`, generates `CHAT_SECRET`, fills in `ASKDARE_MODEL`, offers the optional bot settings and runs one web dyno. The `Procfile`'s longer keep-alive outlasts Heroku's router, so answers aren't cut off.

Then check the live app with the production values, from your copy:

```bash
npx @boldare/askdare doctor --url https://<your app> --env-file .env.production.local
```

Limits are counted in each instance's memory. With more than one instance, add `@boldare/askdare-upstash` so they share them. The full steps are in `node_modules/@boldare/askdare/docs/deployment.md`; before the chat goes public, work through `going-public.md` next to it.

The starter keeps conversations at OpenAI, which is fine to start with. For production, read `own-your-data.md`, next to `deployment.md` in `node_modules/@boldare/askdare/docs/`.

## Embed the chat on another site

Add the site to `ASKDARE_ALLOWED_ORIGINS` (comma-separated) where the app runs, then paste this into its pages:

```html
<script src="https://<your app>/api/chat/widget.js?bot=support" async></script>
```
