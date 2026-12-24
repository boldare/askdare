// Core's browser client and the protocol's validation, re-exported from source for the adapters,
// which bundle them (ADR-0043, decision 2). Nothing here may depend on an adapter's ecosystem.
export { isBasePath } from '../../askdare/src/base-path';
export {
  ChatClient,
  type ChatClientOptions,
  type OutgoingMessage,
  SessionRefused,
  type UploadedFile,
  type UploadResult,
} from '../../askdare/src/chat/chat-client';
export { prepareFile, UnsupportedFileError } from '../../askdare/src/chat/prepare-file';
export { browserStorage, memoryStorage, type SafeStorage } from '../../askdare/src/chat/storage';
export { formatText } from '../../askdare/src/i18n/format';
export type {
  ApprovalAnswer,
  ApprovalState,
  HistoryApproval,
} from '../../askdare/src/protocol/approval';
export {
  type CitationEvent,
  type ConversationCreatedEvent,
  ERROR_CODES,
  type ErrorCode,
  type ErrorEvent,
  type FeedbackHandle,
  type FormEvent,
  type HandoffEvent,
  MESSAGE_END_REASONS,
  type MessageEndEvent,
  type MessageEndReason,
  type MessageStartEvent,
  PROTOCOL_EVENT_TYPES,
  type ProtocolEvent,
  type ProtocolEventType,
  type ReasoningEvent,
  type RepliesEvent,
  type TextDeltaEvent,
  type ToolApprovalEvent,
  type ToolStatusEvent,
  type ToolUiEvent,
  type UserAckEvent,
} from '../../askdare/src/protocol/events';
export type {
  ChatForm,
  FormPurpose,
  FormState,
  HistoryForm,
} from '../../askdare/src/protocol/forms';
export type { HandoffState } from '../../askdare/src/protocol/handoff';
export type {
  HistoryCitation,
  HistoryMessage,
  HistoryResponse,
} from '../../askdare/src/protocol/history';
export type { ToolUi } from '../../askdare/src/protocol/tool-ui';
export { parseEvent, parseFormFieldErrors } from '../../askdare/src/protocol/validate';
export {
  type FormReply,
  type HandoffForm,
  type HandoffReply,
  type PostReply,
  readFormReply,
  readHandoffReply,
} from './post-replies';
export { type SettledTool, StepTools } from './step-tools';
export { prepareUploads, UploadRefused, type UploadSource } from './uploads';
