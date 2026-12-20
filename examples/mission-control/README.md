# Mission Control: an askdare bot on live data

The space bot from [askdare's site](https://askdare.vercel.app/examples/space), as an app of your own. Ask where the International Space Station is, when the next rocket launches, or for NASA's picture of the day: the bot calls one of three [tools](https://github.com/boldare/askdare/blob/main/docs/tools.md) on public APIs, answers in a few sentences, and each result shows as a card under the answer, with options to click next.

It shows:

- **Tools on live data:** `defineTool` with a zod input, a timeout, and a result the model reads.
- **Cards:** each tool's `ui` picks what the visitor's card gets; a React component draws it in the chat inside the page (`@boldare/askdare/react`).
- **Reply options:** each tool's `replies` suggests what to ask next.
- **A cache in front of the APIs**, so the bot stays within their limits and answers from an older copy, with its time, when one is down.

The site's version also has attachments, a lead form and handoff; this one keeps to the tools.

## Start

1. Create the app:

   ```bash
   npx create-next-app --example https://github.com/boldare/askdare/tree/main/examples/mission-control my-mission-control
   ```

2. Copy `.env.example` to `.env.local` and fill it in:
   - `OPENAI_API_KEY`: a key from a dedicated OpenAI project with a hard spend limit.
   - `CHAT_SECRET`: at least 32 random characters. The command in `.env.example` generates one.
   - `ASKDARE_MODEL`: a current OpenAI model your project may use, one that calls tools.
   - Optional: `SPACE_USER_AGENT`, your app's name and a way to reach you, sent to the APIs with every request. Set it before you deploy; see [The APIs](#the-apis).
   - Optional: `SPACEDEVS_API_KEY`, a [Launch Library 2 key](https://github.com/TheSpaceDevs/Tutorials/blob/main/faqs/faq_LL2.md#how-do-i-get-an-api-key) from The Space Devs, only if 15 calls an hour per IP aren't enough.

   **No NASA key.** NASA archived the APOD API at `api.nasa.gov` (and with it `DEMO_KEY`) in December 2026; the picture of the day now comes from NASA's science site, which takes no key.
3. Run `npm run dev` and open <http://localhost:3000>.
4. In a second terminal, check the setup:

   ```bash
   npx @boldare/askdare doctor
   ```

Under `npm run dev` the launches come from `lldev.thespacedevs.com`, The Space Devs' copy for development: no limit, but its data is old. `npm run build && npm start` uses the real schedule.

## What is where

| File | What it does |
| --- | --- |
| `askdare.config.ts` | The bot: model, instructions, its tools and its look. |
| `space/tools.ts` | The three tools: what each asks, what the model reads (`execute`), what its card gets (`ui`) and the options under the answer (`replies`). |
| `space/apis.ts` | The requests to the three APIs and the few fields kept from each answer. |
| `space/cache.ts` | The cache in this server's memory. |
| `space/cards.tsx`, `space/cards.css` | The cards. `space/world-map.ts` is the ISS card's map, inline SVG. |
| `app/page.tsx`, `app/space-chat.tsx` | The page, and the chat inside it with the cards. |
| `app/api/chat/[...path]/route.ts` | The chat's API. `maxDuration` must stay a literal in this file. |

The askdare guides are in `node_modules/@boldare/askdare/docs/`: tools (and tool cards), reply options, the chat inside your page (React), styling, deployment and going public.

## First exercise: change a tool

The ISS's position from wheretheiss.at says whether the station is in sunlight or in Earth's shadow. The tool gives that to the model (`visibility` in `execute`'s result), but not to the card. Show it:

1. In `space/tools.ts`, add `visibility: result.visibility,` to what `issPosition`'s `ui` returns.
2. In `space/cards.tsx`, `IssCard`'s `data` now has `visibility`, typed: TypeScript knows each card's data from its tool's `ui`, through `satisfies Chat.ToolRenderers<…>` at the end of the file. Add a fact to the card's list:

   ```tsx
   <div>
     <dt>Sunlight</dt>
     <dd>{data.visibility === 'daylight' ? 'In sunlight' : 'In Earth’s shadow'}</dd>
   </div>
   ```

3. Ask "Where is the ISS?" again. The card has the new line.

Next, change `replies` to suggest other questions, or write a fourth tool: give it a name, a description the model reads, a zod `input` and an `execute`, add it to `spaceTools`, and a card to `spaceCards` if it has a `ui`. Tools in general: `node_modules/@boldare/askdare/docs/tools.md`.

## The APIs

Only the server calls them, through the cache, never the visitor's browser: the APIs ask for it, and it keeps visitors' IP addresses away from them. None of them is connected to askdare or endorses it; don't use their logos, or suggest that they endorse your app. Their terms were checked on 2026-12-02: read them again before you change how the app calls one.

| | wheretheiss.at | Launch Library 2 (The Space Devs) | NASA's Astronomy Picture of the Day |
| --- | --- | --- | --- |
| Tool | `get_iss_position` | `get_next_launches` | `get_space_picture` |
| Endpoint | `api.wheretheiss.at/v1/satellites/25544`, then `/v1/coordinates/…` for the country below | `ll.thespacedevs.com/2.3.0/launches/upcoming/` | The feed `science.nasa.gov/feed/apod-basic/` (30 days); `science.nasa.gov/wp-json/wp/v2/apod-basic/{YYMMDD}` for older days |
| Key | None | None; optional `SPACEDEVS_API_KEY` | None |
| Limit | 350 requests per 5 minutes, per IP | 15 requests an hour, per IP, without a key | None published |
| Cached for | 10 seconds | 10 minutes | Today's 1 hour, older days 24 hours |
| From the cache when it's down | Up to 10 minutes old | Up to 7 days old | Up to 30 days old |
| Terms | None published; no credit required | [The Space Devs' terms of use](https://github.com/TheSpaceDevs/Tutorials/blob/main/faqs/faq_TSD.md#terms-of-use): use the data as you like, but add value rather than forward it; no guarantee of accuracy | No terms for the endpoints; [many pictures are copyrighted](https://science.nasa.gov/apod/apod-about), and NASA [asks to be credited](https://www.nasa.gov/nasa-brand-center/images-and-media/) |
| Credit on the card | "Position: wheretheiss.at" | "Launch data: The Space Devs" | The picture's own credit line, and "Astronomy Picture of the Day, NASA" linked to its page |

- **Images:** the cards show no launch images (each has its own licence, some non-commercial) and never APOD's picture, only a link to it on NASA's site: the feed can't say which pictures are free to show.
- **`User-Agent`:** every request sends `SPACE_USER_AGENT`, or `askdare-mission-control` with a link to this example. The Space Devs ask to know who is calling: before you deploy, set it to your app's name and a website or repository, such as `my-space-bot/1.0 (+https://github.com/you/my-space-bot)`.
- **When an API is down,** the tool answers from the cache if it has a copy and the card says how old it is, or returns `{ error }`, so the model says the data is unavailable and no card is drawn.

## Deploy

It deploys like any Next.js app: the steps, the variables and what to check are in `node_modules/@boldare/askdare/docs/deployment.md`, and before the chat goes public, `going-public.md` next to it. Set `ASKDARE_MODEL` wherever the app builds, and `SPACE_USER_AGENT`.

**The cache is the simplest one that works on one machine:** a `Map` in the server's memory. That is fine for `npm start` on one server or one container. On serverless hosts such as Vercel, or with more than one instance, each instance keeps its own copies and asks the APIs on its own, and Launch Library 2's 15 calls an hour per IP are shared with the host's other customers. There, keep the copies in a shared store, such as Redis (Upstash's free tier on Vercel): read it before the API, write each new copy to it with an expiry as long as a stale copy may answer (`staleMs`), and let one instance at a time refresh a key. askdare's site does this in [`site/examples/space/cache.ts`](https://github.com/boldare/askdare/blob/main/site/examples/space/cache.ts), with a copy in memory in front of Redis. The chat's own limits are counted per instance too: `@boldare/askdare-upstash` shares them.

The chat here is inside the app's own page. To put it on other sites with a script tag, see `node_modules/@boldare/askdare/docs/embedding.md`: the widget's iframe shows askdare's own page, which can't draw your cards, unless the bot's `embedPath` points it at a page of your app that renders them ("Your own page in the iframe" in `configuration.md`).

## Credits

Position: [wheretheiss.at](https://wheretheiss.at/). Launch data: [The Space Devs](https://thespacedevs.com/llapi), Launch Library 2. Pictures: [Astronomy Picture of the Day](https://apod.nasa.gov/apod/), NASA, with each picture's own credit. None of them is connected to askdare, or endorses it.
