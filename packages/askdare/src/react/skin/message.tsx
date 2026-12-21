import {
  Citations,
  Form,
  HandoffStatus,
  Message,
  MessageAuthor,
  MessageFiles,
  MessageText,
  QuickReplies,
  ToolApproval,
  ToolResults,
  useMessage,
} from '@boldare/askdare/react';
import type { ReactElement } from 'react';
import { Avatar } from './avatar';
import { useSkin } from './context';
import { Feedback } from './feedback';

/**
 * One message: the assistant's face beside its answers, then text, a call to approve, tool cards,
 * files, sources, a handoff's status, forms, rating and, under the latest answer, the options the
 * visitor can click (unless the theme puts them above the message field). A person's message in a
 * live chat has their label instead of the assistant's face.
 */
export function DefaultMessage(): ReactElement {
  const message = useMessage();
  const { variants } = useSkin().bot;
  return (
    <Message>
      {message.role === 'assistant' && !message.author && <Avatar size="small" />}
      <div data-ask-part="message-body">
        <MessageAuthor />
        <MessageText />
        <ToolApproval />
        <ToolResults />
        <MessageFiles />
        <Citations />
        <HandoffStatus />
        {message.forms?.map((form) => (
          <Form key={form.callId} form={form} />
        ))}
        <Feedback />
        {variants.replies === 'answer' && <QuickReplies />}
      </div>
    </Message>
  );
}
