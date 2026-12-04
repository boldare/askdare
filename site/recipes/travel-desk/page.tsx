// In your app: app/travel-desk/page.tsx, a Server Component.
import { getChatConfig } from '@boldare/askdare/next';
import type { ReactElement } from 'react';
import { bots } from './bot';
import { DeskChat } from './desk-chat';
import { HOTEL } from './hotel';

export default function TravelDeskPage(): ReactElement {
  const config = getChatConfig({ bots, bot: 'desk' });
  return (
    <main>
      <h1>{HOTEL.name} travel desk</h1>
      <DeskChat config={config} />
      {/* The credits again, outside the chat: easy to find even before a card is drawn. */}
      <footer>
        <p>
          Daily summaries based on data from <a href="https://api.met.no/">MET Norway</a>, under{' '}
          <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>; MET Norway isn't
          responsible for them. Holiday data:{' '}
          <a href="https://www.openholidaysapi.org/en/">OpenHolidays API</a>, under the{' '}
          <a href="https://opendatacommons.org/licenses/odbl/">ODbL</a>.
        </p>
      </footer>
    </main>
  );
}
