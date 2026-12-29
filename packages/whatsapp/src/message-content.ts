import { getContentType, normalizeMessageContent, type proto, type WAMessageContent } from "baileys";

export type MediaKind = "image" | "video" | "audio" | "voice_note" | "document" | "sticker";

export type ParsedContent = {
  body: string;
  mediaType: MediaKind | null;
  mediaMimetype: string | null;
  quotedMessageId: string | null;
};

type Described = Omit<ParsedContent, "quotedMessageId">;

type Attachments = Pick<proto.IMessage, "imageMessage" | "videoMessage" | "documentMessage">;

type Menu = { lines: (string | null | undefined)[]; options: string[]; attachments?: Attachments | null };

type ContextCarrier = { contextInfo?: { stanzaId?: string | null } | null };

const IGNORED_TYPES = new Set<string>([
  "protocolMessage",
  "reactionMessage",
  "pollUpdateMessage",
  "senderKeyDistributionMessage",
  "messageContextInfo",
  "encReactionMessage",
  "keepInChatMessage",
]);

export function parseContent(raw: WAMessageContent | null | undefined): ParsedContent | null {
  const content = normalizeMessageContent(raw);
  if (!content) return null;

  const type = getContentType(content);
  if (!type || IGNORED_TYPES.has(type)) return null;

  const node = content[type] as ContextCarrier | string | null | undefined;
  const quotedMessageId =
    node && typeof node === "object" ? (node.contextInfo?.stanzaId ?? null) : null;

  const parsed = describe(type, content);
  if (!parsed) return null;

  return { ...parsed, quotedMessageId };
}

export function attachedMedia(raw: WAMessageContent | null | undefined): WAMessageContent | null {
  const content = normalizeMessageContent(raw);
  if (!content) return null;

  const template = content.templateMessage;
  const holder: Attachments | null | undefined =
    content.buttonsMessage ??
    template?.hydratedTemplate ??
    template?.hydratedFourRowTemplate ??
    interactiveAttachments(template?.interactiveMessageTemplate ?? content.interactiveMessage);

  if (holder?.documentMessage) return { documentMessage: holder.documentMessage };
  if (holder?.imageMessage) return { imageMessage: holder.imageMessage };
  if (holder?.videoMessage) return { videoMessage: holder.videoMessage };
  return null;
}

function describe(type: keyof WAMessageContent, content: WAMessageContent): Described | null {
  const text = (body: string | null | undefined) =>
    body ? { body, mediaType: null, mediaMimetype: null } : null;

  switch (type) {
    case "conversation":
      return text(content.conversation);
    case "extendedTextMessage":
      return text(content.extendedTextMessage?.text);
    case "imageMessage":
      return media("image", content.imageMessage?.mimetype, content.imageMessage?.caption);
    case "videoMessage":
    case "ptvMessage": {
      const video = content.videoMessage ?? content.ptvMessage;
      return media("video", video?.mimetype, video?.caption);
    }
    case "audioMessage":
      return media(
        content.audioMessage?.ptt ? "voice_note" : "audio",
        content.audioMessage?.mimetype,
        null
      );
    case "documentMessage": {
      const doc = content.documentMessage;
      return media("document", doc?.mimetype, [doc?.fileName, doc?.caption].filter(Boolean).join(" — "));
    }
    case "stickerMessage":
      return media("sticker", content.stickerMessage?.mimetype, null);
    case "locationMessage": {
      const loc = content.locationMessage;
      const where = [loc?.name, loc?.address].filter(Boolean).join(", ");
      return text(`[location] ${[where, coordinates(loc)].filter(Boolean).join(" ")}`.trim());
    }
    case "liveLocationMessage":
      return text(`[live location] ${coordinates(content.liveLocationMessage)}`.trim());
    case "contactMessage":
      return text(`[contact] ${contactLabel(content.contactMessage) ?? ""}`.trim());
    case "contactsArrayMessage": {
      const contacts = labels(content.contactsArrayMessage?.contacts, contactLabel);
      return text(`[contacts] ${contacts.join(", ")}`.trim());
    }
    case "pollCreationMessage":
    case "pollCreationMessageV2":
    case "pollCreationMessageV3": {
      const poll =
        content.pollCreationMessage ?? content.pollCreationMessageV2 ?? content.pollCreationMessageV3;
      const options = (poll?.options ?? []).map((option) => option.optionName).filter(Boolean);
      return text(`[poll] ${poll?.name ?? ""}${options.length ? `: ${options.join(" / ")}` : ""}`);
    }
    case "buttonsResponseMessage":
      return text(content.buttonsResponseMessage?.selectedDisplayText);
    case "listResponseMessage":
      return text(content.listResponseMessage?.title);
    case "templateButtonReplyMessage":
      return text(content.templateButtonReplyMessage?.selectedDisplayText);
    case "interactiveResponseMessage":
      return text(content.interactiveResponseMessage?.body?.text);
    case "buttonsMessage": {
      const menu = content.buttonsMessage;
      return describeMenu({
        lines: [menu?.text, menu?.contentText, menu?.footerText],
        options: labels(menu?.buttons, (button) => button.buttonText?.displayText),
        attachments: menu,
      });
    }
    case "listMessage": {
      const menu = content.listMessage;
      return describeMenu({
        lines: [menu?.title, menu?.description, menu?.footerText],
        options: (menu?.sections ?? []).flatMap((section) => labels(section.rows, rowLabel)),
      });
    }
    case "templateMessage": {
      const template = content.templateMessage;
      const hydrated = template?.hydratedTemplate ?? template?.hydratedFourRowTemplate;
      if (!hydrated) return describeMenu(interactiveMenu(template?.interactiveMessageTemplate));
      return describeMenu({
        lines: [hydrated.hydratedTitleText, hydrated.hydratedContentText, hydrated.hydratedFooterText],
        options: labels(hydrated.hydratedButtons, templateButtonLabel),
        attachments: hydrated,
      });
    }
    case "interactiveMessage":
      return describeMenu(interactiveMenu(content.interactiveMessage));
    default:
      return null;
  }
}

function describeMenu({ lines, options, attachments }: Menu): Described | null {
  const body = [...lines, options.length ? `[options] ${options.join(" / ")}` : null].filter(Boolean).join("\n");

  if (attachments?.documentMessage) {
    const { mimetype, fileName } = attachments.documentMessage;
    return media("document", mimetype, [fileName, body].filter(Boolean).join(" — "));
  }
  if (attachments?.imageMessage) return media("image", attachments.imageMessage.mimetype, body);
  if (attachments?.videoMessage) return media("video", attachments.videoMessage.mimetype, body);

  return body ? { body, mediaType: null, mediaMimetype: null } : null;
}

function interactiveMenu(message: proto.Message.IInteractiveMessage | null | undefined): Menu {
  const cards = (message?.carouselMessage?.cards ?? []).map(interactiveMenu);
  return {
    lines: [
      message?.header?.title,
      message?.header?.subtitle,
      message?.body?.text,
      message?.footer?.text,
      ...cards.flatMap((card) => card.lines),
    ],
    options: [
      ...(message?.nativeFlowMessage?.buttons ?? []).flatMap(nativeFlowLabels),
      ...cards.flatMap((card) => card.options),
    ],
    attachments: interactiveAttachments(message),
  };
}

function interactiveAttachments(message: proto.Message.IInteractiveMessage | null | undefined): Attachments | undefined {
  const headers = [message?.header, ...(message?.carouselMessage?.cards ?? []).map((card) => card.header)];
  return headers.find((header) => header?.documentMessage || header?.imageMessage || header?.videoMessage) ?? undefined;
}

function nativeFlowLabels(button: proto.Message.InteractiveMessage.NativeFlowMessage.INativeFlowButton): string[] {
  const params = parseParams(button.buttonParamsJson);
  if (Array.isArray(params.sections)) {
    return params.sections.flatMap((section: { rows?: proto.Message.ListMessage.IRow[] } | null) =>
      labels(Array.isArray(section?.rows) ? section.rows : [], rowLabel)
    );
  }
  return labels([params], (param) =>
    withDetail(param.display_text ?? button.name, param.url ?? param.copy_code ?? param.phone_number)
  );
}

function parseParams(json: string | null | undefined): Record<string, unknown> {
  try {
    const params: unknown = JSON.parse(json || "{}");
    return params && typeof params === "object" ? (params as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function templateButtonLabel(button: proto.IHydratedTemplateButton): string | null {
  const { quickReplyButton, urlButton, callButton } = button;
  return withDetail(
    quickReplyButton?.displayText ?? urlButton?.displayText ?? callButton?.displayText,
    urlButton?.url ?? callButton?.phoneNumber
  );
}

function rowLabel(row: proto.Message.ListMessage.IRow): string | null {
  return withDetail(row.title, row.description);
}

function contactLabel(contact: proto.Message.IContactMessage | null | undefined): string | null {
  const phones = vcardPhones(contact?.vcard).join(" / ");
  return withDetail(contact?.displayName, phones) ?? (phones || null);
}

function vcardPhones(vcard: string | null | undefined): string[] {
  const lines = (vcard ?? "").replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const phones = lines.flatMap((line) => {
    const [, params, value] = /^(?:[\w-]+\.)?TEL([^:]*):(.*)$/i.exec(line) ?? [];
    if (value === undefined) return [];
    const whatsappId = /;waid=(\d+)/i.exec(params)?.[1];
    const phone = whatsappId ? `+${whatsappId}` : value.replace(/^tel:/i, "").trim();
    return phone ? [phone] : [];
  });
  return [...new Set(phones)];
}

function withDetail(label: unknown, detail: unknown): string | null {
  if (typeof label !== "string" || !label) return null;
  return typeof detail === "string" && detail ? `${label} (${detail})` : label;
}

function labels<T>(items: T[] | null | undefined, read: (item: T) => string | null | undefined): string[] {
  return (items ?? []).filter(Boolean).map(read).filter((label): label is string => Boolean(label));
}

function coordinates(
  loc: { degreesLatitude?: number | null; degreesLongitude?: number | null } | null | undefined
): string {
  return loc?.degreesLatitude != null && loc?.degreesLongitude != null
    ? `${loc.degreesLatitude},${loc.degreesLongitude}`
    : "";
}

function media(
  kind: MediaKind,
  mimetype: string | null | undefined,
  caption: string | null | undefined
): Described {
  const label = kind === "voice_note" ? "voice note" : kind;
  return {
    body: caption ? `[${label}] ${caption}` : `[${label}]`,
    mediaType: kind,
    mediaMimetype: mimetype ?? null,
  };
}
