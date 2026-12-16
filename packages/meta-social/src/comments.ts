import { createMetaSocialClient } from "./internal/meta-social-client.js";
import type {
  CreateMetaSocialClientOptions,
  MetaSocialClient,
} from "./internal/meta-social-client.js";

export type {
  DeleteCommentInput,
  ListCommentsInput,
  MetaSocialRequestOptions,
  ModerateCommentInput,
  ReplyToCommentInput,
} from "./internal/meta-social-client.js";
export type {
  CommentMutationResult,
  CommentPlatform,
  CommentReplyResult,
  MetaComment,
} from "./internal/types.js";

/**
 * Facebook Comment listing/moderation plus Facebook and Instagram
 * reply/deletion. The platform discriminator on replies selects the documented
 * provider edge.
 */
export type MetaCommentsClient = Pick<
  MetaSocialClient,
  | "deleteComment"
  | "hideComment"
  | "listComments"
  | "moderateComment"
  | "replyToComment"
>;

export function createMetaCommentsClient(
  options: CreateMetaSocialClientOptions
): MetaCommentsClient {
  return createMetaSocialClient(options);
}
