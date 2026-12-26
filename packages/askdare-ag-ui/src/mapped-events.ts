import type { ProtocolEventType } from '@boldare/askdare-client';

/**
 * The protocol's event types `EventMapper` handles, some on purpose with no AG-UI event. A type the
 * protocol adds fails the coverage test until it is mapped here (ADR-0043, decision 7).
 */
export const MAPPED_EVENT_TYPES: readonly ProtocolEventType[] = [
  'conversation.created',
  'user.ack',
  'message.start',
  'reasoning',
  'text.delta',
  'citation',
  'tool.status',
  'tool.ui',
  'replies',
  'handoff',
  // Whether a person is offered (ADR-0056): no AG-UI event, on purpose.
  'handoff.offer',
  'form',
  'tool.approval',
  'message.end',
  'error',
];
