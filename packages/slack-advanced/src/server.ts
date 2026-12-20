import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SlackClient } from "./slack-client.js";
import { ElevenLabsSTTClient } from "./elevenlabs-client.js";
import { UserTools } from "./tools/users.js";
import { MessagingTools, isAiAttributionEnabled } from "./tools/messaging.js";
import { StyleAnalysisTools } from "./tools/style-analysis.js";
import { ThreadTools } from "./tools/threads.js";
import { AudioTools } from "./tools/audio.js";
import { ImageTools } from "./tools/images.js";
import { UploadTools } from "./tools/uploads.js";
import { DiscoveryTools } from "./tools/discovery.js";
import { FileAccessPolicy, parseAllowedDirs } from "./file-access.js";
import { SlackLogin, defaultTokenFile, resolveToken } from "./login.js";
import {
  SearchUsersParamsSchema,
  GetUserProfileParamsSchema,
  GetUserInfoParamsSchema,
  SendDmParamsSchema,
  GetDmHistoryParamsSchema,
  ListChannelMessagesParamsSchema,
  AnalyzeWritingStyleParamsSchema,
  GetThreadFromLinkParamsSchema,
  TranscribeAudioParamsSchema,
  AnalyzeImageParamsSchema,
  GetFileInfoParamsSchema,
  DownloadFileParamsSchema,
  SendChannelMessageParamsSchema,
  SendAudioParamsSchema,
  SendImageParamsSchema,
  SendFileParamsSchema,
  EditMessageParamsSchema,
  DeleteMessageParamsSchema,
  AddReactionParamsSchema,
  RemoveReactionParamsSchema,
  CreateChannelParamsSchema,
  CreateGroupDmParamsSchema,
  CreateDraftParamsSchema,
  WaitForReplyParamsSchema,
  SearchMessagesParamsSchema,
  ListChannelsParamsSchema,
  ScheduleMessageParamsSchema,
  DeleteScheduledMessageParamsSchema,
} from "./types.js";

export class SlackAdvancedMCPServer {
  private readonly server: McpServer;
  private readonly userTools: UserTools;
  private readonly messagingTools: MessagingTools;
  private readonly styleTools: StyleAnalysisTools;
  private readonly threadTools: ThreadTools;
  private readonly audioTools: AudioTools;
  private readonly imageTools: ImageTools;
  private readonly uploadTools: UploadTools;
  private readonly discoveryTools: DiscoveryTools;
  private readonly login: SlackLogin | null;

  constructor() {
    const tokenFile = defaultTokenFile(process.env);
    const { token: slackToken } = resolveToken(process.env, tokenFile);
    const loginUrl = process.env.SLACK_LOGIN_URL?.trim() ?? "";
    if (!slackToken && !loginUrl) {
      throw new Error("Missing Slack credentials: set SLACK_LOGIN_URL to sign in through the team's Slack app, or SLACK_USER_TOKEN (xoxp-... user token)");
    }

    this.server = new McpServer({
      name: "slack-advanced-mcp-server",
      version: "1.0.0",
    });

    const slack = new SlackClient(
      slackToken,
      process.env.SLACK_USERS_CACHE_PATH,
      process.env.SLACK_USERS_CACHE_TTL_MINUTES ? parseInt(process.env.SLACK_USERS_CACHE_TTL_MINUTES, 10) : undefined
    );

    const elevenLabsKey = process.env.ELEVENLABS_API_KEY;
    const defaultVoiceId = process.env.ELEVENLABS_DEFAULT_VOICE_ID;
    const elevenlabs = elevenLabsKey ? new ElevenLabsSTTClient(elevenLabsKey, defaultVoiceId) : null;

    if (!elevenLabsKey) {
      console.error("⚠️  ELEVENLABS_API_KEY not set — audio transcription will be unavailable");
    }

    this.userTools = new UserTools(slack);
    this.messagingTools = new MessagingTools(slack, isAiAttributionEnabled(process.env.SLACK_AI_ATTRIBUTION));
    this.styleTools = new StyleAnalysisTools(slack);
    this.threadTools = new ThreadTools(slack);
    const files = new FileAccessPolicy(parseAllowedDirs(process.env.SLACK_FILE_ALLOWED_DIRS));

    this.audioTools = new AudioTools(slack, elevenlabs);
    this.imageTools = new ImageTools(slack, files);
    this.uploadTools = new UploadTools(slack, elevenlabs, files);
    this.discoveryTools = new DiscoveryTools(slack);
    this.login = loginUrl ? new SlackLogin({ relayUrl: loginUrl, tokenFile, onToken: (token) => slack.setToken(token) }) : null;

    this.setupTools();
  }

  private setupTools(): void {
    if (this.login) {
      const login = this.login;
      this.server.registerTool("slack_login", {
        title: "Sign in to Slack",
        description:
          "Sign the user in to Slack through the team's shared Slack app, so every other tool runs as them. Opens the Slack consent page in the browser and waits for the user to click Allow. Call it when a tool fails with NOT_SIGNED_IN, or with restart: true to sign in again (another account, or new permissions). If it answers pending, ask the user to finish on the Slack page and call it again.",
        inputSchema: { restart: z.boolean().optional().describe("Start a new login even if one is already signed in or waiting") },
      }, async (params, extra) => {
        try {
          const result = await login.run({ restart: params.restart === true, signal: extra?.signal });
          return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { content: [{ type: "text" as const, text: message }], isError: true };
        }
      });
    }

    this.server.registerTool("search_users", {
      title: "Search Users",
      description:
        "Fuzzy search for Slack users by name, real name, display name, username or email, ignoring accents and punctuation. Includes people from other organizations connected by Slack Connect who share a channel or a DM with the user, marked external. Returns ranked results with match scores.",
      inputSchema: SearchUsersParamsSchema.shape,
    }, async (params) => {
      return this.userTools.searchUsers(SearchUsersParamsSchema.parse(params));
    });

    this.server.registerTool("get_user_profile", {
      title: "Get User Profile",
      description:
        "Get full profile of a Slack user including title, status, timezone, and avatar.",
      inputSchema: GetUserProfileParamsSchema.shape,
    }, async (params) => {
      return this.userTools.getUserProfile(GetUserProfileParamsSchema.parse(params));
    });

    this.server.registerTool("get_user_info", {
      title: "Get User Info",
      description:
        "Get comprehensive information about a Slack user including presence, admin status, timezone details, locale, phone, and all profile fields. Resolves user by name, email, or ID. Uses the Slack users.info API for real-time data.",
      inputSchema: GetUserInfoParamsSchema.shape,
    }, async (params) => {
      return this.userTools.getUserInfo(GetUserInfoParamsSchema.parse(params));
    });

    this.server.registerTool("send_dm", {
      title: "Send DM",
      description:
        "Send a direct message to a user. Resolves user by name, email, or ID automatically, and also takes an existing DM id (D...) or its link, which is the sure way to reach someone from another organization over Slack Connect; a name that matches more than one person returns an AMBIGUOUS_USER error with the candidates instead of guessing. Opens DM channel if needed. Messages are sent as the authenticated user, and support optional message metadata. Text is markdown by default and can be sent as raw Slack mrkdwn with format. The reply echoes sent_text, which is exactly what Slack stored.",
      inputSchema: SendDmParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.sendDm(SendDmParamsSchema.parse(params));
    });

    this.server.registerTool("send_channel_message", {
      title: "Send Channel Message",
      description:
        "Send a message to a Slack channel. Accepts channel ID or #channel-name, and supports thread replies and optional message metadata. Text is markdown by default: **bold**, [label](url), lists and quotes are converted to Slack mrkdwn, and links with a non-web scheme such as hive:// survive the conversion. Text already written in Slack mrkdwn (*bold*, <url|label>) passes through untouched when format is mrkdwn. The reply echoes sent_text, which is exactly what Slack stored. Messages are sent as the authenticated user.",
      inputSchema: SendChannelMessageParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.sendChannelMessage(SendChannelMessageParamsSchema.parse(params));
    });

    this.server.registerTool("get_dm_history", {
      title: "Get DM History",
      description:
        "Get DM conversation history with a user. Resolves user by name, email, or ID, or takes the DM id (D...) directly. Supports pagination.",
      inputSchema: GetDmHistoryParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.getDmHistory(GetDmHistoryParamsSchema.parse(params));
    });

    this.server.registerTool("list_channel_messages", {
      title: "List Channel Messages",
      description:
        "List recent messages from a Slack channel. Accepts channel ID or #channel-name. Supports pagination via cursor and time-range filtering via oldest/latest timestamps. Resolves user names for each message author.",
      inputSchema: ListChannelMessagesParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.listChannelMessages(ListChannelMessagesParamsSchema.parse(params));
    });

    this.server.registerTool("analyze_writing_style", {
      title: "Analyze Writing Style",
      description:
        "Analyze a user's writing style from their messages. Returns metrics like avg length, emoji usage, punctuation patterns, vocabulary richness, formality score, and top words. Useful for understanding communication patterns or drafting messages in someone's style.",
      inputSchema: AnalyzeWritingStyleParamsSchema.shape,
    }, async (params) => {
      return this.styleTools.analyzeWritingStyle(AnalyzeWritingStyleParamsSchema.parse(params));
    });

    this.server.registerTool("get_thread_from_link", {
      title: "Get Thread From Link",
      description:
        "Extract the messages of a Slack thread given the link to its first message or to any reply in it. Resolves user names and returns structured message data with participants. Long threads paginate: pass next_cursor back as cursor.",
      inputSchema: GetThreadFromLinkParamsSchema.shape,
    }, async (params) => {
      return this.threadTools.getThreadFromLink(GetThreadFromLinkParamsSchema.parse(params));
    });

    this.server.registerTool("transcribe_audio", {
      title: "Transcribe Audio",
      description:
        "Download an audio file shared in Slack and transcribe it using ElevenLabs STT. Returns text with word-level timestamps and speaker diarization. Requires ELEVENLABS_API_KEY.",
      inputSchema: TranscribeAudioParamsSchema.shape,
    }, async (params) => {
      return this.audioTools.transcribeAudio(TranscribeAudioParamsSchema.parse(params));
    });

    this.server.registerTool("analyze_image", {
      title: "Analyze Image",
      description:
        "Download an image shared in Slack and return it as base64 content for the model to analyze directly. Optionally include a specific question about the image.",
      inputSchema: AnalyzeImageParamsSchema.shape,
    }, async (params) => {
      return this.imageTools.analyzeImage(AnalyzeImageParamsSchema.parse(params));
    });

    this.server.registerTool("get_file_info", {
      title: "Get File Info",
      description:
        "Get metadata about a file shared in Slack (name, type, size, permalink, download URL).",
      inputSchema: GetFileInfoParamsSchema.shape,
    }, async (params) => {
      return this.imageTools.getFileInfo(GetFileInfoParamsSchema.parse(params));
    });

    this.server.registerTool("download_file", {
      title: "Download File",
      description:
        "Download a file shared in Slack and return its content. Text-based files (HTML, JSON, CSV, code, etc.) are returned as UTF-8 text. Binary files are returned as base64. Use file IDs from get_dm_history or get_file_info. Pass output_path (absolute) to write the file to disk instead of returning its content inline — recommended for large files.",
      inputSchema: DownloadFileParamsSchema.shape,
    }, async (params) => {
      return this.imageTools.downloadFile(DownloadFileParamsSchema.parse(params));
    });

    this.server.registerTool("send_audio", {
      title: "Send Audio",
      description:
        "Send an audio message to a Slack user (DM) or channel. Can generate speech from text using ElevenLabs TTS (pass 'text' param) or upload an existing audio file (pass file_path or file_base64). Supports thread replies.",
      inputSchema: SendAudioParamsSchema.shape,
    }, async (params) => {
      return this.uploadTools.sendAudio(SendAudioParamsSchema.parse(params));
    });

    this.server.registerTool("send_image", {
      title: "Send Image",
      description:
        "Upload and send an image to a Slack user (DM) or channel. Accepts a file path on disk or base64-encoded content. Supports thread replies. The caption is sent as raw Slack mrkdwn by default, so write *bold* and <url|label>; pass format markdown to write **bold** and [label](url) instead.",
      inputSchema: SendImageParamsSchema.shape,
    }, async (params) => {
      return this.uploadTools.sendImage(SendImageParamsSchema.parse(params));
    });

    this.server.registerTool("send_file", {
      title: "Send File",
      description:
        "Upload and send any file to a Slack user (DM) or channel. Accepts a file path on disk, base64-encoded content, or raw text content. Works with any file type (PDF, CSV, HTML, ZIP, etc.). Supports thread replies.",
      inputSchema: SendFileParamsSchema.shape,
    }, async (params) => {
      return this.uploadTools.sendFile(SendFileParamsSchema.parse(params));
    });

    this.server.registerTool("edit_message", {
      title: "Edit Message",
      description:
        "Edit a message that was previously sent by the authenticated user. Requires the channel (ID or #channel-name) and message timestamp (ts). Only your own messages can be edited.",
      inputSchema: EditMessageParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.editMessage(EditMessageParamsSchema.parse(params));
    });

    this.server.registerTool("delete_message", {
      title: "Delete Message",
      description:
        "Delete a message from a channel or DM. You can delete your own messages, or any message in channels where the token has admin permissions.",
      inputSchema: DeleteMessageParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.deleteMessage(DeleteMessageParamsSchema.parse(params));
    });

    this.server.registerTool("add_reaction", {
      title: "Add Reaction",
      description:
        "Add an emoji reaction to a message. Use emoji names without colons (e.g. thumbsup, heart, eyes, white_check_mark, rocket).",
      inputSchema: AddReactionParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.addReaction(AddReactionParamsSchema.parse(params));
    });

    this.server.registerTool("remove_reaction", {
      title: "Remove Reaction",
      description:
        "Remove an emoji reaction from a message. Only removes reactions added by the authenticated user.",
      inputSchema: RemoveReactionParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.removeReaction(RemoveReactionParamsSchema.parse(params));
    });

    this.server.registerTool("create_channel", {
      title: "Create Channel",
      description:
        "Create a new Slack channel (public or private) and optionally invite users to it. Users can be referenced by ID, email, or display name; a name that matches more than one person is reported in invite_errors instead of guessing. Optionally sets a topic and purpose. Returns the new channel ID, invited users, and any invite errors. Requires channels:manage and/or groups:write scopes, plus channels:write.invites for inviting members.",
      inputSchema: CreateChannelParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.createChannel(CreateChannelParamsSchema.parse(params));
    });

    this.server.registerTool("create_group_dm", {
      title: "Create Group DM",
      description:
        "Open a multi-person direct message (MPDM / group DM) with multiple users and optionally post a message in it. Users can be referenced by ID, email, or display name (the authenticated user is added automatically, up to 8 other members). If any user cannot be resolved, or a name matches more than one person, nothing is opened and resolve_errors lists what to fix. Requires the mpim:write scope.",
      inputSchema: CreateGroupDmParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.createGroupDm(CreateGroupDmParamsSchema.parse(params));
    });

    this.server.registerTool("create_draft", {
      title: "Create Draft",
      description:
        "Leave a message as a draft in the user's Slack composer instead of sending it, so a human reviews and presses send. Addresses a user (DM) or a channel, and a thread when thread_ts is given. Text is markdown: bold, italic, strikethrough, inline code, code blocks, links, lists and quotes are carried into the composer as real formatting. Slack exposes no user-token API to read, edit or delete a draft afterwards, so a draft can only be changed from the Slack app.",
      inputSchema: CreateDraftParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.createDraft(CreateDraftParamsSchema.parse(params));
    });

    this.server.registerTool("search_messages", {
      title: "Search Messages",
      description:
        "Search messages across the workspace the authenticated user can see, with Slack's own search. Supports modifiers such as in:#channel, from:@user, has:link, before: and after:. Returns channel, author, text, ts and permalink for each match. Requires the search:read scope.",
      inputSchema: SearchMessagesParamsSchema.shape,
    }, async (params) => {
      return this.discoveryTools.searchMessages(SearchMessagesParamsSchema.parse(params));
    });

    this.server.registerTool("list_channels", {
      title: "List Channels",
      description:
        "List conversations the token can see (public and private channels by default; also group DMs and DMs via types). Returns id, name, privacy, membership, member count, topic and purpose. Paginate with next_cursor; name_contains filters each page.",
      inputSchema: ListChannelsParamsSchema.shape,
    }, async (params) => {
      return this.discoveryTools.listChannels(ListChannelsParamsSchema.parse(params));
    });

    this.server.registerTool("schedule_message", {
      title: "Schedule Message",
      description:
        "Schedule a message to be posted later in a channel, DM channel or thread, as the authenticated user. post_at is Unix seconds or an ISO 8601 date with timezone, up to 120 days ahead. Returns scheduled_message_id, which delete_scheduled_message uses to cancel it. Text follows the same markdown rules as send_channel_message.",
      inputSchema: ScheduleMessageParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.scheduleMessage(ScheduleMessageParamsSchema.parse(params));
    });

    this.server.registerTool("delete_scheduled_message", {
      title: "Delete Scheduled Message",
      description:
        "Cancel a message scheduled with schedule_message before it is posted, using its channel and scheduled_message_id.",
      inputSchema: DeleteScheduledMessageParamsSchema.shape,
    }, async (params) => {
      return this.messagingTools.deleteScheduledMessage(DeleteScheduledMessageParamsSchema.parse(params));
    });

    this.server.registerTool("wait_for_reply", {
      title: "Wait For Reply",
      description:
        "Block and poll Slack until a specific user replies in a DM or thread, then return their message text. Use this after send_dm/send_channel_message to wait for a human's answer and continue the conversation: pass the same user and the ts of your message as since_ts. Watches the 1:1 DM by default, or a channel/thread when channel/thread_ts are provided. Polls every poll_interval_seconds (default 5) until the user replies or timeout_seconds elapses (default 600, max 3600). Returns { replied, text, ts } on success, { replied: false, timed_out: true } on timeout, or { cancelled: true } if interrupted. Only messages authored by the target user count as a reply.",
      inputSchema: WaitForReplyParamsSchema.shape,
    }, async (params, extra) => {
      return this.messagingTools.waitForReply(WaitForReplyParamsSchema.parse(params), extra?.signal);
    });
  }

  async start(): Promise<void> {
    try {
      const transport = new StdioServerTransport();
      await this.server.connect(transport);
      console.error("✅ Slack Advanced MCP Server started");
    } catch (error) {
      console.error(
        "Failed to start Slack Advanced MCP Server:",
        error instanceof Error ? error.message : error
      );
      process.exit(1);
    }
  }

  setupGracefulShutdown(): void {
    const shutdown = async (signal: string): Promise<void> => {
      console.error(`Received ${signal}, shutting down gracefully...`);
      process.exit(0);
    };

    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("uncaughtException", async (error) => {
      console.error("Uncaught exception:", error);
      process.exit(1);
    });
    process.on("unhandledRejection", async (reason) => {
      console.error("Unhandled rejection:", reason);
      process.exit(1);
    });
  }
}
