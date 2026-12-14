import { defineTool } from '@boldare/askdare';
import { z } from 'zod';
import { HOLIDAYS_CREDIT, openHolidays } from './holidays';
import { HOTEL } from './hotel';
import { METNO_CREDIT, metnoForecast } from './metno';
import { restaurant, WEEKDAYS } from './restaurant';

// The time in a time zone and ECB exchange rates: the site's own tools, in site/tools.ts.
export { currentTime, exchangeRate } from '@/tools';

/*
 * Required, with no default: your app and a contact, for example
 * "linden-house.example/1.0 (+https://linden-house.example/contact)". MET Norway refuses requests
 * without one, and OpenHolidays gets the same. Never copy someone else's.
 */
const userAgent = process.env.API_USER_AGENT ?? '';
const forecast = metnoForecast({ userAgent });
const holidays = openHolidays({ userAgent });

export const weather = defineTool({
  name: 'get_weather',
  description: `The weather forecast at ${HOTEL.name} in ${HOTEL.city}, one summary per day for up to 7 days: the sky around noon, the lowest and highest temperature in °C, precipitation in mm and the strongest wind in m/s.`,
  // No place to pick: the coordinates are the hotel's, never the model's.
  input: z.object({}),
  execute: async (_input, { signal }) => {
    const result = await forecast(HOTEL, signal);
    if (!result.ok) {
      return {
        error:
          result.reason === 'setup'
            ? 'The weather service is not set up.'
            : 'The forecast is unavailable right now.',
      };
    }
    return { place: HOTEL.city, days: result.days, credit: METNO_CREDIT };
  },
  // The card draws the days and the credit (cards.tsx).
  ui: (result) => ('days' in result ? { place: result.place, days: result.days } : undefined),
});

const DAY = 24 * 60 * 60 * 1000;

export const publicHolidays = defineTool({
  name: 'get_public_holidays',
  description: `Public holidays in ${HOTEL.countryName} between two dates, at most 62 days apart: shops, museums and offices may be closed. A regional holiday names its regions (ISO 3166-2).`,
  input: z.object({
    from: z.iso.date().describe('The first day, YYYY-MM-DD'),
    to: z.iso.date().describe('The last day, YYYY-MM-DD'),
  }),
  execute: async ({ from, to }, { signal }) => {
    if (to < from || Date.parse(to) - Date.parse(from) > 62 * DAY) {
      return { error: 'Ask for at most 62 days, the first day before the last.' };
    }
    const list = await holidays(HOTEL.country, from, to, signal);
    // The weather still answers when the holidays are down.
    if (!list) return { error: 'Holiday data is unavailable right now.' };
    return { country: HOTEL.countryName, from, to, holidays: list, credit: HOLIDAYS_CREDIT };
  },
  ui: (result) =>
    'holidays' in result
      ? { country: result.country, from: result.from, to: result.to, holidays: result.holidays }
      : undefined,
});

export const findTable = defineTool({
  name: 'find_table',
  description:
    'Free dinner tables at the hotel restaurant on the next given weekday; today counts while a seating is still ahead. Use it before the booking form.',
  input: z.object({ day: z.enum(WEEKDAYS).describe('The weekday') }),
  execute: async ({ day }) => restaurant.freeSeatings(day),
  // Up to three seatings and a way out fit the limit of four. A click sends the label as the
  // guest's message; the model then shows the booking form.
  replies: ({ seatings }) => [...seatings.map((seating) => seating.label), 'Another day'],
});
