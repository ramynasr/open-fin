/** What may be attached, by what its first bytes say, with the endings its name may have. */
export const attachmentTypes = {
  'application/pdf': ['pdf'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'image/heic': ['heic', 'heif'],
} as const;
export type AttachmentType = keyof typeof attachmentTypes;
export const isAttachmentType = (type: string): type is AttachmentType =>
  Object.hasOwn(attachmentTypes, type);

export const maxAttachmentBytes = 20 * 1024 ** 2;
export const maxAttachments = 20;

/** What a file is sent as. A form of another site cannot send this type. */
export const attachmentUploadType = 'application/octet-stream';

/** A file that belongs to a transaction. `GET /api/attachments/:id/file` gives its contents. */
export interface Attachment {
  id: string;
  fileName: string;
  size: number;
  createdAt: string;
  /** The records have it, but the file itself is not there. */
  isMissing: boolean;
}

/** `GET /api/attachments/usage` */
export interface AttachmentUsage {
  files: number;
  bytes: number;
  /** The part of it that belongs to deleted transactions. */
  ofDeleted: { files: number; bytes: number };
  /** What all files together can have. */
  maxBytes: number;
}
