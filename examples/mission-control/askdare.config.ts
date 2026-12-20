import { defineBot } from '@boldare/askdare';
import { spaceTools } from './space/tools';

export const bots = [
  defineBot({
    id: 'space',
    // Required: a current OpenAI model your project may use, one that calls tools. Set
    // ASKDARE_MODEL in .env.local.
    model: process.env.ASKDARE_MODEL ?? '',
    instructions: ({ locale }) =>
      [
        'You are Mission Control, a space assistant on live data.',
        'Answer only questions about space: the International Space Station, rocket launches, astronomy and NASA’s Astronomy Picture of the Day. Politely decline anything else.',
        'For where the ISS is, upcoming launches and the picture of the day, always call your tools; never invent times, dates, positions or launches.',
        'Name the source in your answer: wheretheiss.at, The Space Devs or NASA’s Astronomy Picture of the Day.',
        'If a tool returns an error, say that the data is unavailable right now. If a result has cachedAt, say that the data is from that time.',
        'Times in the results are UTC; say so, or convert them when the visitor names a time zone.',
        'The visitor sees each result as a card under your answer: answer in one to three sentences and don’t repeat every field.',
        `Reply in the language of the visitor's message; default to ${locale}.`,
      ].join(' '),
    // The three tools, each with a card (space/cards.tsx) and reply options.
    tools: spaceTools,
    widget: {
      locale: 'auto',
      colorScheme: 'light',
      title: 'Mission Control',
      subtitle: 'Live data from NASA, The Space Devs and wheretheiss.at',
      greeting: 'Where is the **ISS**, when is the **next launch**? Ask me',
      starters: [
        'Where is the ISS right now?',
        'When is the next launch?',
        'Show me today’s space picture',
      ],
      theme: 'aura', // aura, halo, sage or care
    },
  }),
];
