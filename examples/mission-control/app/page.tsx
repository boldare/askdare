import { getChatConfig } from '@boldare/askdare/next';
import { bots } from '../askdare.config';
import { SpaceChat } from './space-chat';

export default function Home() {
  // Only what browsers may see: texts, the theme and the stylesheets. Never the model or the tools.
  const config = getChatConfig({ bots, bot: 'space' });
  return (
    <main>
      <h1>Mission Control</h1>
      <p>
        Ask where the ISS is, when the next rocket launches, or for today’s space picture. The
        answers come from three public APIs through the bot’s tools in <code>space/tools.ts</code>,
        and each result shows as a card (<code>space/cards.tsx</code>) under the answer.
      </p>
      <SpaceChat config={config} />
      <p className="credits">
        Data: <a href="https://wheretheiss.at/">wheretheiss.at</a>,{' '}
        <a href="https://thespacedevs.com/llapi">The Space Devs</a> and{' '}
        <a href="https://apod.nasa.gov/apod/">NASA’s Astronomy Picture of the Day</a>, cached on the
        server. None of them is connected to askdare, or endorses it.
      </p>
    </main>
  );
}
