import { describe, expect, it } from "vitest";

import {
  prepareCreatePost,
  prepareDeletePost,
  prepareMediaAppend,
  prepareMediaFinalize,
  prepareMediaInitialize,
  prepareThread,
} from "./write-requests.js";

describe("X write request planning", () => {
  it("prepares create and reply bodies without touching the network", () => {
    expect(
      prepareCreatePost({
        media: [{ kind: "photo", mediaId: "1880028106020515840" }],
        replySettings: "mentionedUsers",
        replyToPostId: "1346889436626259968",
        text: "A reply",
      })
    ).toStrictEqual({
      body: {
        media: { media_ids: ["1880028106020515840"] },
        reply: { in_reply_to_tweet_id: "1346889436626259968" },
        reply_settings: "mentionedUsers",
        text: "A reply",
      },
      method: "POST",
      path: "/2/tweets",
      requiresUserContext: true,
    });
  });

  it("validates required create inputs and prepares a delete request", () => {
    expect(() => prepareCreatePost({ text: "" })).toThrow(
      "An X Post requires text or at least one media ID."
    );
    expect(() => prepareDeletePost("bad-id")).toThrow(
      "X Post ID must contain 1 to 19 digits."
    );
    expect(prepareDeletePost("1346889436626259968")).toStrictEqual({
      method: "DELETE",
      path: "/2/tweets/1346889436626259968",
      requiresUserContext: true,
    });
  });

  it("does not impose an undocumented text limit and validates media kinds", () => {
    expect(
      prepareCreatePost({
        media: ["1", "2", "3", "4"].map((mediaId) => ({
          kind: "photo" as const,
          mediaId,
        })),
        text: "x".repeat(281),
      })
    ).toStrictEqual({
      body: {
        media: { media_ids: ["1", "2", "3", "4"] },
        text: "x".repeat(281),
      },
      method: "POST",
      path: "/2/tweets",
      requiresUserContext: true,
    });
    expect(() =>
      prepareCreatePost({
        media: ["1", "2", "3", "4", "5"].map((mediaId) => ({
          kind: "photo" as const,
          mediaId,
        })),
      })
    ).toThrow("An X Post can attach at most four photos.");
    expect(() =>
      prepareCreatePost({
        media: [
          { kind: "animated-gif", mediaId: "1" },
          { kind: "photo", mediaId: "2" },
        ],
      })
    ).toThrow(
      "An X Post can attach one animated GIF or video without other media."
    );
    expect(
      prepareCreatePost({
        media: [{ kind: "video", mediaId: "1" }],
      }).body
    ).toStrictEqual({
      media: { media_ids: ["1"] },
      text: "",
    });
  });

  it("prepares a thread as a previous-created-post chain", () => {
    expect(
      prepareThread([
        { text: "One" },
        {
          media: [{ kind: "animated-gif", mediaId: "1880028106020515840" }],
          replySettings: "verified",
          text: "Two",
        },
      ])
    ).toStrictEqual({
      posts: [
        {
          body: { text: "One" },
          method: "POST",
          path: "/2/tweets",
          requiresUserContext: true,
        },
        {
          body: {
            media: { media_ids: ["1880028106020515840"] },
            reply_settings: "verified",
            text: "Two",
          },
          method: "POST",
          path: "/2/tweets",
          requiresUserContext: true,
        },
      ],
      replyStrategy: "previous-created-post",
    });
  });

  it("prepares the current v2 chunked media handshake", () => {
    expect(
      prepareMediaInitialize({
        additionalOwners: ["2244994945"],
        mediaCategory: "tweet_video",
        mediaType: "video/mp4",
        shared: true,
        totalBytes: 1_048_576,
      })
    ).toMatchObject({
      body: {
        additional_owners: ["2244994945"],
        media_category: "tweet_video",
        media_type: "video/mp4",
        shared: true,
        total_bytes: 1_048_576,
      },
      path: "/2/media/upload/initialize",
    });
    expect(() =>
      prepareMediaInitialize({
        mediaCategory: "tweet_video",
        mediaType: "video/mp4",
        totalBytes: -1,
      })
    ).toThrow("X media totalBytes must be a non-negative safe integer.");
    expect(() =>
      prepareMediaInitialize({
        mediaCategory: "tweet_video",
        mediaType: "video/mp4",
        totalBytes: 17_179_869_185,
      })
    ).toThrow("X media totalBytes cannot exceed 17179869184.");

    const media = new Blob(["chunk"]);
    expect(
      prepareMediaAppend({
        media,
        mediaId: "1880028106020515840",
        segmentIndex: 999,
      })
    ).toMatchObject({
      body: { media, segment_index: 999 },
      path: "/2/media/upload/1880028106020515840/append",
    });
    expect(() =>
      prepareMediaAppend({
        media,
        mediaId: "1880028106020515840",
        segmentIndex: -1,
      })
    ).toThrow("X media segmentIndex must be an integer from 0 to 999.");
    expect(() =>
      prepareMediaAppend({
        media,
        mediaId: "1880028106020515840",
        segmentIndex: 1000,
      })
    ).toThrow("X media segmentIndex must be an integer from 0 to 999.");
    expect(prepareMediaFinalize("1880028106020515840").path).toBe(
      "/2/media/upload/1880028106020515840/finalize"
    );
  });
});
