import { describe, expect, it } from "vitest";
import { attachedMedia, parseContent } from "./message-content.js";

describe("parseContent", () => {
  it("reads plain and extended text", () => {
    expect(parseContent({ conversation: "oi" })?.body).toBe("oi");
    expect(parseContent({ extendedTextMessage: { text: "link aqui" } })?.body).toBe("link aqui");
  });

  it("unwraps disappearing messages", () => {
    const parsed = parseContent({
      ephemeralMessage: { message: { extendedTextMessage: { text: "some em 7 dias" } } },
    });
    expect(parsed).toMatchObject({ body: "some em 7 dias", mediaType: null });
  });

  it("unwraps view once media and keeps the caption", () => {
    const parsed = parseContent({
      viewOnceMessageV2: {
        message: { imageMessage: { mimetype: "image/jpeg", caption: "olha" } },
      },
    });
    expect(parsed).toMatchObject({ body: "[image] olha", mediaType: "image", mediaMimetype: "image/jpeg" });
  });

  it("reads documents sent with a caption", () => {
    const parsed = parseContent({
      documentWithCaptionMessage: {
        message: {
          documentMessage: { mimetype: "application/pdf", fileName: "nota.pdf", caption: "segue a nota" },
        },
      },
    });
    expect(parsed).toMatchObject({ body: "[document] nota.pdf — segue a nota", mediaType: "document" });
  });

  it("tells voice notes from audio files", () => {
    expect(parseContent({ audioMessage: { ptt: true, mimetype: "audio/ogg; codecs=opus" } })).toMatchObject({
      body: "[voice note]",
      mediaType: "voice_note",
    });
    expect(parseContent({ audioMessage: { mimetype: "audio/mpeg" } })?.mediaType).toBe("audio");
  });

  it("describes locations, contacts and polls", () => {
    expect(
      parseContent({
        locationMessage: { name: "Escola", address: "Rua A", degreesLatitude: -23.5, degreesLongitude: -46.6 },
      })?.body
    ).toBe("[location] Escola, Rua A -23.5,-46.6");
    expect(parseContent({ contactMessage: { displayName: "Ana" } })?.body).toBe("[contact] Ana");
    expect(
      parseContent({
        pollCreationMessageV3: { name: "Reunião?", options: [{ optionName: "Sim" }, { optionName: "Não" }] },
      })?.body
    ).toBe("[poll] Reunião?: Sim / Não");
  });

  it("keeps the phone numbers of shared contacts", () => {
    const vcard = (...lines: string[]) => ["BEGIN:VCARD", "VERSION:3.0", ...lines, "END:VCARD"].join("\n");
    expect(
      parseContent({
        contactMessage: {
          displayName: "Ana",
          vcard: vcard("FN:Ana", "item1.TEL;waid=5511987654321:+55 11 98765-4321", "item1.X-ABLabel:Mobile"),
        },
      })?.body
    ).toBe("[contact] Ana (+5511987654321)");
    expect(
      parseContent({
        contactsArrayMessage: {
          contacts: [
            {
              displayName: "Bia",
              vcard: vcard(
                "TEL;type=CELL;waid=5511912345678:+55 11 91234-5678",
                "TEL;type=HOME;waid=5511912345678:+55 11 91234-5678",
                "TEL;type=WORK:+55 11 3333-4444"
              ),
            },
            { displayName: "No phone", vcard: vcard("FN:No phone") },
            { vcard: "BEGIN:VCARD\r\nTEL;type=CELL;wa\r\n id=15550100:+1 555 0100\r\nEND:VCARD" },
          ],
        },
      })?.body
    ).toBe("[contacts] Bia (+5511912345678 / +55 11 3333-4444), No phone, +15550100");
  });

  it("reads menus with buttons and lists", () => {
    expect(
      parseContent({
        buttonsMessage: {
          contentText: "Talk to an agent now?",
          footerText: "Support",
          buttons: [{ buttonText: { displayText: "Yes" } }, { buttonText: { displayText: "Not now" } }],
        },
      })?.body
    ).toBe("Talk to an agent now?\nSupport\n[options] Yes / Not now");
    expect(
      parseContent({
        listMessage: {
          title: "Menu",
          description: "Pick a subject",
          buttonText: "See options",
          sections: [{ rows: [{ title: "Billing", description: "invoices" }] }, { rows: [{ title: "Other" }] }],
        },
      })?.body
    ).toBe("Menu\nPick a subject\n[options] Billing (invoices) / Other");
  });

  it("reads hydrated templates", () => {
    expect(
      parseContent({
        templateMessage: {
          hydratedTemplate: {
            hydratedTitleText: "Order 12",
            hydratedContentText: "It is on the way",
            hydratedButtons: [
              { quickReplyButton: { displayText: "Thanks" } },
              { urlButton: { displayText: "Track", url: "https://example.com/12" } },
              { callButton: { displayText: "Call", phoneNumber: "+15550100" } },
            ],
          },
        },
      })?.body
    ).toBe("Order 12\nIt is on the way\n[options] Thanks / Track (https://example.com/12) / Call (+15550100)");
  });

  it("reads interactive messages, their lists and their carousels", () => {
    expect(
      parseContent({
        viewOnceMessage: {
          message: {
            interactiveMessage: {
              header: { title: "Plan" },
              body: { text: "Which one?" },
              nativeFlowMessage: {
                buttons: [
                  { name: "quick_reply", buttonParamsJson: '{"display_text":"Family","id":"1"}' },
                  { name: "cta_copy", buttonParamsJson: '{"display_text":"Copy code","copy_code":"123"}' },
                  {
                    name: "single_select",
                    buttonParamsJson: '{"title":"More","sections":[{"rows":[{"title":"Company","id":"2"},null]},null]}',
                  },
                  { name: "send_location", buttonParamsJson: "not json" },
                ],
              },
            },
          },
        },
      })?.body
    ).toBe("Plan\nWhich one?\n[options] Family / Copy code (123) / Company / send_location");
    expect(
      parseContent({
        templateMessage: {
          interactiveMessageTemplate: {
            body: { text: "Offers" },
            carouselMessage: {
              cards: [
                {
                  body: { text: "Card one" },
                  nativeFlowMessage: { buttons: [{ name: "quick_reply", buttonParamsJson: '{"display_text":"Pick"}' }] },
                },
              ],
            },
          },
        },
      })?.body
    ).toBe("Offers\nCard one\n[options] Pick");
  });

  it("reads the answer picked in an interactive message", () => {
    expect(parseContent({ interactiveResponseMessage: { body: { text: "Family" } } })?.body).toBe("Family");
  });

  it("keeps the file that comes with a menu", () => {
    const documentMessage = { mimetype: "application/pdf", fileName: "invoice.pdf" };
    const messages = [
      { interactiveMessage: { header: { documentMessage }, body: { text: "Your invoice" } } },
      { buttonsMessage: { documentMessage, contentText: "Your invoice" } },
      { templateMessage: { hydratedTemplate: { documentMessage, hydratedContentText: "Your invoice" } } },
      {
        interactiveMessage: {
          body: { text: "Your invoice" },
          carouselMessage: { cards: [{ header: { title: "" } }, { header: { documentMessage } }] },
        },
      },
    ];
    for (const message of messages) {
      expect(parseContent(message)).toMatchObject({
        body: "[document] invoice.pdf — Your invoice",
        mediaType: "document",
        mediaMimetype: "application/pdf",
      });
      expect(attachedMedia(message)).toEqual({ documentMessage });
    }
    expect(attachedMedia({ documentMessage })).toBeNull();
    expect(attachedMedia({ interactiveMessage: { body: { text: "No file" } } })).toBeNull();
  });

  it("keeps the id of the quoted message", () => {
    const parsed = parseContent({
      extendedTextMessage: { text: "isso", contextInfo: { stanzaId: "ABC123" } },
    });
    expect(parsed?.quotedMessageId).toBe("ABC123");
  });

  it("ignores reactions, protocol messages and empty content", () => {
    expect(parseContent({ reactionMessage: { text: "👍" } })).toBeNull();
    expect(parseContent({ protocolMessage: { type: 0 } })).toBeNull();
    expect(parseContent({ conversation: "" })).toBeNull();
    expect(parseContent({ buttonsMessage: { buttons: [] } })).toBeNull();
    expect(parseContent(null)).toBeNull();
  });
});
