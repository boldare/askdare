import { LoopVideo } from '../loop-video';

/** The one-click deploy, recorded by tools/recording. */
export function DeployVideo() {
  return (
    <figure className="deploy-video">
      <LoopVideo
        src="/deploy-flow.mp4"
        poster="/deploy-flow.jpg"
        width={1280}
        height={800}
        label="The one-click deploy: the /deploy page makes the CHAT_SECRET, Vercel deploys the starter, and the new app's chat answers."
      />
      <figcaption>The whole flow, in 19 seconds.</figcaption>
    </figure>
  );
}
