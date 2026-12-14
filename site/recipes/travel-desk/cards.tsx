'use client';

import * as Chat from '@boldare/askdare/react';
import type { ReactElement } from 'react';
// Types only: the tools run on the server and never reach this bundle.
import type { publicHolidays, weather } from './tools';

const shortDay = (date: string): string =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

/**
 * The days of `get_weather`, with the credit MET Norway's licence (CC BY 4.0) asks for. The
 * summaries are ours, derived from their data, and the credit says so.
 */
function WeatherCard({ data }: Chat.ToolRendererProps<typeof weather>): ReactElement {
  return (
    <figure className="weather-card">
      <figcaption>Weather in {data.place}</figcaption>
      <table>
        <tbody>
          {data.days.map((day) => (
            <tr key={day.date}>
              <th scope="row">{shortDay(day.date)}</th>
              <td>{day.sky}</td>
              <td>
                {day.lowC}° to {day.highC}°C
              </td>
              <td>{day.precipitationMm} mm</td>
              <td>{day.windMs} m/s</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="card-credit">
        Daily summaries based on data from{' '}
        <Chat.Link href="https://api.met.no/">MET Norway</Chat.Link>,{' '}
        <Chat.Link href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</Chat.Link>
      </p>
    </figure>
  );
}

/** The holidays of `get_public_holidays`, with the credit the ODbL asks for. */
function HolidaysCard({ data }: Chat.ToolRendererProps<typeof publicHolidays>): ReactElement {
  return (
    <figure className="holidays-card">
      <figcaption>Public holidays in {data.country}</figcaption>
      {data.holidays.length === 0 ? (
        <p>
          None from {shortDay(data.from)} to {shortDay(data.to)}.
        </p>
      ) : (
        <ul>
          {data.holidays.map((holiday) => (
            <li key={`${holiday.date} ${holiday.name}`}>
              {shortDay(holiday.date)}: {holiday.name}
              {!holiday.nationwide && ` (only in ${holiday.regions?.join(', ') || 'some regions'})`}
            </li>
          ))}
        </ul>
      )}
      <p className="card-credit">
        Holiday data:{' '}
        <Chat.Link href="https://www.openholidaysapi.org/en/">OpenHolidays API</Chat.Link>,{' '}
        <Chat.Link href="https://opendatacommons.org/licenses/odbl/">ODbL</Chat.Link>
      </p>
    </figure>
  );
}

export const toolRenderers = {
  get_weather: WeatherCard,
  get_public_holidays: HolidaysCard,
} satisfies Chat.ToolRenderers<[typeof weather, typeof publicHolidays]>;
