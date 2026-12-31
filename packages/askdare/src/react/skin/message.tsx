import {
  Citations,
  Day,
  Form,
  HandoffStatus,
  Message,
  MessageAuthor,
  MessageFiles,
  MessageNotices,
  MessageText,
  MessageTime,
  QuickReplies,
  ToolApproval,
  ToolResults,
  useMessage,
} from '@boldare/askdare/react';
import type { ReactElement } from 'react';
import { Avatar, PersonAvatar } from './avatar';
import { useSkin } from './context';
import { Feedback } from './feedback';

/**
 * One message, after its day's separator when it is the day's first: the assistant's face beside
 * its answers, then text, a call to approve, tool cards, files, sources, when it was written, forms,
 * a handoff's status and link, rating and, under the latest answer, the options the visitor can
 * click (unless the theme puts them above the message field). A person's message in a live chat
 * has their face and label instead of the assistant's. After the message, the lines of what
 * happened in a live chat then, across the conversation.
 */
export function DefaultMessage(): ReactElement {
  const message = useMessage();
  const { variants } = useSkin().bot;
  return (
    <>
      <Day />
      <Message>
        {message.role === 'assistant' &&
          (message.author ? <PersonAvatar /> : <Avatar size="small" />)}
        <div data-ask-part="message-body">
          <MessageAuthor />
          <MessageText />
          <ToolApproval />
          <ToolResults />
          <MessageFiles />
          <Citations />
          <MessageTime />
          {message.forms?.map((form) => (
            <Form key={form.callId} form={form} />
          ))}
          {/* After the forms, so the site's link follows a form for a message (ADR-0056). */}
          <HandoffStatus />
          <Feedback />
          {variants.replies === 'answer' && <QuickReplies />}
        </div>
      </Message>
      <MessageNotices />
    </>
  );
}
