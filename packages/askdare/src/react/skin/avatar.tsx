import { useMessage } from '@boldare/askdare/react';
import { type ReactElement, useState } from 'react';
import { useSkin } from './context';
import { PersonIcon, SparkIcon } from './icons';

/** The first letters of up to two words, or nothing. */
const initials = (title: string): string =>
  title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0]?.toUpperCase() ?? '')
    .join('');

/** The assistant's face: the configured picture, else the preset's orb, icon or initials. */
export function Avatar({ size }: { readonly size: 'small' | 'large' }): ReactElement | null {
  const { bot } = useSkin();
  const variant = bot.avatar ? 'image' : bot.variants.avatar;
  if (variant === 'none') return null;
  return (
    <span data-ask-part="avatar" data-kind={variant} data-size={size} aria-hidden="true">
      {variant === 'image' && <img src={bot.avatar} alt="" />}
      {variant === 'orb' && <span data-ask-part="orb" />}
      {variant === 'icon' && <SparkIcon size={size === 'large' ? 28 : 16} />}
      {variant === 'initials' && (initials(bot.title) || 'AI')}
    </span>
  );
}

/**
 * The face of a person writing in a live chat (ADR-0044), beside their messages: their picture
 * from the live channel, else their initials, else a person icon. The picture loads only from an
 * `https:` address, without a referrer, and gives way to the initials if it fails. None when the
 * look has no avatars.
 */
export function PersonAvatar(): ReactElement | null {
  const { name = '', avatar } = useMessage();
  const { bot } = useSkin();
  /** The picture that failed to load. */
  const [failed, setFailed] = useState<string>();
  if (bot.variants.avatar === 'none') return null;
  const picture = avatar?.startsWith('https://') && avatar !== failed ? avatar : undefined;
  const letters = initials(name);
  return (
    <span
      data-ask-part="avatar"
      data-kind={picture ? 'image' : letters ? 'initials' : 'icon'}
      data-size="small"
      data-author="person"
      aria-hidden="true"
    >
      {picture ? (
        <img src={picture} alt="" referrerPolicy="no-referrer" onError={() => setFailed(picture)} />
      ) : (
        letters || <PersonIcon />
      )}
    </span>
  );
}
