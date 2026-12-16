export type XPostReplySetting =
  | "following"
  | "mentionedUsers"
  | "subscribers"
  | "verified";

export type XCreatePostMediaKind = "animated-gif" | "photo" | "video";

export interface XCreatePostMediaAttachment {
  kind: XCreatePostMediaKind;
  mediaId: string;
}

export interface PrepareCreatePostInput {
  media?: readonly XCreatePostMediaAttachment[];
  replySettings?: XPostReplySetting;
  replyToPostId?: string;
  text?: string;
}

export interface XCreatePostBody {
  media?: { media_ids: string[] };
  reply?: { in_reply_to_tweet_id: string };
  reply_settings?: XPostReplySetting;
  text: string;
}

export interface XCreatePostRequest {
  body: XCreatePostBody;
  method: "POST";
  path: "/2/tweets";
  requiresUserContext: true;
}

export interface XDeletePostRequest {
  method: "DELETE";
  path: `/2/tweets/${string}`;
  requiresUserContext: true;
}

export interface XThreadPostInput {
  media?: readonly XCreatePostMediaAttachment[];
  replySettings?: XPostReplySetting;
  text?: string;
}

export interface XThreadPlan {
  posts: readonly XCreatePostRequest[];
  replyStrategy: "previous-created-post";
}

export type XMediaCategory =
  | "amplify_video"
  | "dm_gif"
  | "dm_image"
  | "dm_video"
  | "subtitles"
  | "tweet_gif"
  | "tweet_image"
  | "tweet_video";

export type XMediaType =
  | "image/bmp"
  | "image/gif"
  | "image/jpeg"
  | "image/pjpeg"
  | "image/png"
  | "image/tiff"
  | "image/webp"
  | "model/gltf-binary"
  | "model/vnd.usdz+zip"
  | "text/srt"
  | "text/vtt"
  | "video/mp2t"
  | "video/mp4"
  | "video/quicktime"
  | "video/webm";

export interface PrepareMediaInitializeInput {
  additionalOwners?: readonly string[];
  mediaCategory: XMediaCategory;
  mediaType: XMediaType;
  shared?: boolean;
  totalBytes: number;
}

export interface XMediaInitializeRequest {
  body: {
    additional_owners?: string[];
    media_category: XMediaCategory;
    media_type: XMediaType;
    shared?: boolean;
    total_bytes: number;
  };
  method: "POST";
  path: "/2/media/upload/initialize";
  requiresUserContext: true;
}

export interface XMediaAppendRequest {
  body: { media: Blob; segment_index: number };
  method: "POST";
  path: `/2/media/upload/${string}/append`;
  requiresUserContext: true;
}

export interface XMediaFinalizeRequest {
  method: "POST";
  path: `/2/media/upload/${string}/finalize`;
  requiresUserContext: true;
}

// POST /2/tweets and its create-body fields are documented here.
// https://docs.x.com/x-api/posts/create-post
// X API plan availability is documented separately.
// https://docs.x.com/x-api/overview
// This planner deliberately requires user context; the create endpoint documents
// Bearer authorization but does not state a tweet.write scope requirement.
export function prepareCreatePost(
  input: PrepareCreatePostInput
): XCreatePostRequest {
  validateCreatePostInput(input);

  return {
    body: {
      ...(input.media && input.media.length > 0
        ? { media: { media_ids: input.media.map((item) => item.mediaId) } }
        : {}),
      ...(input.replyToPostId
        ? { reply: { in_reply_to_tweet_id: input.replyToPostId } }
        : {}),
      ...(input.replySettings ? { reply_settings: input.replySettings } : {}),
      text: input.text ?? "",
    },
    method: "POST",
    path: "/2/tweets",
    requiresUserContext: true,
  };
}

// DELETE /2/tweets/{id}; the endpoint permits deletion only for an authenticated
// user's own Post.
// https://docs.x.com/x-api/posts/delete-post
// X API plan availability is documented separately.
// https://docs.x.com/x-api/overview
export function prepareDeletePost(postId: string): XDeletePostRequest {
  validateSnowflake(postId, "X Post ID");
  return {
    method: "DELETE",
    path: `/2/tweets/${postId}`,
    requiresUserContext: true,
  };
}

// Threads use the same POST /2/tweets route, replying each item to the prior created ID.
// https://docs.x.com/x-api/posts/manage-tweets/introduction
export function prepareThread(posts: readonly XThreadPostInput[]): XThreadPlan {
  if (posts.length === 0) {
    throw new Error("An X thread requires at least one Post.");
  }

  for (const post of posts) {
    validateCreatePostInput(post);
  }

  return {
    posts: posts.map((post) =>
      prepareCreatePost({
        ...(post.media ? { media: post.media } : {}),
        ...(post.replySettings ? { replySettings: post.replySettings } : {}),
        ...(post.text === undefined ? {} : { text: post.text }),
      })
    ),
    replyStrategy: "previous-created-post",
  };
}

// X API v2 media upload; OAuth user context is required.
// https://docs.x.com/x-api/media/initialize-media-upload
export function prepareMediaInitialize(
  input: PrepareMediaInitializeInput
): XMediaInitializeRequest {
  if (!Number.isSafeInteger(input.totalBytes) || input.totalBytes < 0) {
    throw new Error("X media totalBytes must be a non-negative safe integer.");
  }
  if (input.totalBytes > 17_179_869_184) {
    throw new Error("X media totalBytes cannot exceed 17179869184.");
  }
  for (const owner of input.additionalOwners ?? []) {
    validateSnowflake(owner, "X media additional owner ID");
  }

  return {
    body: {
      ...(input.additionalOwners && input.additionalOwners.length > 0
        ? { additional_owners: [...input.additionalOwners] }
        : {}),
      media_category: input.mediaCategory,
      media_type: input.mediaType,
      ...(input.shared === undefined ? {} : { shared: input.shared }),
      total_bytes: input.totalBytes,
    },
    method: "POST",
    path: "/2/media/upload/initialize",
    requiresUserContext: true,
  };
}

// X API v2 pay-per-use; OAuth user context is required.
// https://docs.x.com/x-api/media/append-media-upload
export function prepareMediaAppend(input: {
  media: Blob;
  mediaId: string;
  segmentIndex: number;
}): XMediaAppendRequest {
  validateSnowflake(input.mediaId, "X media ID");
  if (
    !Number.isInteger(input.segmentIndex) ||
    input.segmentIndex < 0 ||
    input.segmentIndex > 999
  ) {
    throw new Error("X media segmentIndex must be an integer from 0 to 999.");
  }

  return {
    body: { media: input.media, segment_index: input.segmentIndex },
    method: "POST",
    path: `/2/media/upload/${input.mediaId}/append`,
    requiresUserContext: true,
  };
}

// X API v2 pay-per-use; OAuth user context is required.
// https://docs.x.com/x-api/media/finalize-media-upload
export function prepareMediaFinalize(mediaId: string): XMediaFinalizeRequest {
  validateSnowflake(mediaId, "X media ID");
  return {
    method: "POST",
    path: `/2/media/upload/${mediaId}/finalize`,
    requiresUserContext: true,
  };
}

function validateCreatePostInput(input: PrepareCreatePostInput): void {
  const hasText = typeof input.text === "string" && input.text.length > 0;
  const hasMedia = Boolean(input.media && input.media.length > 0);
  if (!hasText && !hasMedia) {
    throw new Error("An X Post requires text or at least one media ID.");
  }
  // The caller-supplied kind must match the initialized upload. Keeping kind
  // beside each ID lets this network-free planner enforce X's attachment mix.
  // https://docs.x.com/x-api/media/quickstart/best-practices
  const media = input.media ?? [];
  for (const attachment of media) {
    if (
      !attachment ||
      (attachment.kind !== "animated-gif" &&
        attachment.kind !== "photo" &&
        attachment.kind !== "video")
    ) {
      throw new Error(
        'X media kind must be "photo", "animated-gif", or "video".'
      );
    }
    validateSnowflake(attachment.mediaId, "X media ID");
  }

  const hasMotionMedia = media.some((item) => item.kind !== "photo");
  if (hasMotionMedia && media.length !== 1) {
    throw new Error(
      "An X Post can attach one animated GIF or video without other media."
    );
  }
  if (!hasMotionMedia && media.length > 4) {
    throw new Error("An X Post can attach at most four photos.");
  }
  if (input.replyToPostId) {
    validateSnowflake(input.replyToPostId, "X reply Post ID");
  }
}

function validateSnowflake(value: string, label: string): void {
  if (!/^\d{1,19}$/u.test(value)) {
    throw new Error(`${label} must contain 1 to 19 digits.`);
  }
}
