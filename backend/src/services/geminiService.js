const { GoogleGenAI, Type } = require("@google/genai");
const { z } = require("zod");
const env = require("../config/env");
const ApiError = require("../utils/ApiError");

const aiClient = env.geminiApiKey
  ? new GoogleGenAI({ apiKey: env.geminiApiKey })
  : null;

function ensureConfiguredClient() {
  if (!aiClient) {
    throw ApiError.internal("GEMINI_API_KEY is not configured on the server.");
  }
}

async function runPrompt({ contents, config }) {
  const response = await aiClient.models.generateContent({
    model: env.geminiModel,
    contents,
    config,
  });

  const rawText =
    typeof response.text === "function" ? response.text() : response.text;

  if (!rawText) {
    throw new Error("Empty response from Gemini");
  }

  return rawText;
}

const extractedReceiptSchema = {
  type: Type.OBJECT,
  required: ["vendor", "total", "lineItems"],
  properties: {
    vendor: { type: Type.STRING, description: "Merchant or vendor name" },
    date: {
      type: Type.STRING,
      description: "ISO date YYYY-MM-DD when visible (interpret numeric dates as DD/MM/YYYY), otherwise empty",
    },
    currency: {
      type: Type.STRING,
      description: "Three-letter currency code such as INR or USD, otherwise empty",
    },
    subtotal: { type: Type.NUMBER },
    tax: { type: Type.NUMBER, description: "GST or tax amount" },
    total: { type: Type.NUMBER },
    category: {
      type: Type.STRING,
      description: "Suggested expense category such as Software, Meals, or Travel",
    },
    notes: { type: Type.STRING },
    warning: {
      type: Type.STRING,
      description: "Warning message if the receipt is in a foreign (non-INR) currency, otherwise empty",
    },
    lineItems: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        required: ["description", "quantity", "rate"],
        properties: {
          description: { type: Type.STRING },
          quantity: { type: Type.NUMBER },
          rate: { type: Type.NUMBER, description: "Unit price" },
        },
      },
    },
  },
};

const normalizedReceiptSchema = z.object({
  vendor: z.string().default(""),
  date: z.string().default(""),
  currency: z.string().default(""),
  subtotal: z.number().default(0),
  tax: z.number().default(0),
  total: z.number().default(0),
  category: z.string().default(""),
  notes: z.string().default(""),
  warning: z.string().default(""),
  lineItems: z
    .array(
      z.object({
        description: z.string().default(""),
        quantity: z.coerce.number().default(1),
        rate: z.coerce.number().default(0),
      })
    )
    .default([]),
});

async function parseReceipt({ buffer, mimeType }) {
  ensureConfiguredClient();

  const instructions = [
    "Extract structured billing details from this receipt or invoice image/PDF for an Indian business.",
    "Include vendor, date, currency, line items (description, quantity, unit rate), subtotal, GST/tax, and total.",
    "Interpret ambiguous numeric dates as DD/MM/YYYY and output ISO YYYY-MM-DD.",
    "If the receipt is in a foreign currency (anything other than INR / ₹ / Rs), do NOT treat or convert the number as rupees: keep the original numbers, mention the foreign currency and original amount in notes, and set warning to alert the user to convert it to INR before saving.",
    "Use an empty string or 0 when a field is not visible, and default missing quantities to 1.",
    "Provide a reasonable expense category.",
  ].join("\n");

  const output = await runPrompt({
    contents: [
      {
        role: "user",
        parts: [
          { text: instructions },
          {
            inlineData: {
              mimeType,
              data: buffer.toString("base64"),
            },
          },
        ],
      },
    ],
    config: {
      responseMimeType: "application/json",
      responseSchema: extractedReceiptSchema,
      temperature: 0.1,
    },
  });

  return normalizedReceiptSchema.parse(JSON.parse(output));
}

async function businessSummary(metrics) {
  ensureConfiguredClient();

  const instructions = [
    "Act as a helpful financial assistant summarizing monthly billing metrics for an Indian small business owner.",
    "Write 2-3 plain-text sentences in Indian English without markdown or bullet points.",
    "Format all currency amounts in ₹ using Indian lakh/crore grouping (e.g., ₹1,23,456), and refer to tax as GST.",
    "Cover month-over-month revenue change (with a percentage when possible), overdue invoice count and amount, and one concrete next step using exact figures.",
    "",
    "METRICS:",
    JSON.stringify(metrics),
  ].join("\n");

  const summaryText = await runPrompt({
    contents: [{ role: "user", parts: [{ text: instructions }] }],
    config: { temperature: 0.5 },
  });

  return summaryText.trim();
}

async function paymentReminder({ tone, invoice, client, company, daysOverdue }) {
  ensureConfiguredClient();

  const toneInstruction =
    tone === "firm"
      ? "firm yet professional for a noticeably overdue invoice"
      : tone === "final"
      ? "direct and serious as a final reminder before escalation while staying polite"
      : "warm, polite, and friendly as a gentle reminder";

  const instructions = [
    `Draft a payment reminder email in Indian English using a ${toneInstruction} tone.`,
    "Format all currency amounts in ₹ using Indian lakh/crore grouping (e.g., ₹1,23,456), and refer to tax as GST if mentioned.",
    "Start with a concise subject line, leave a blank line, and follow with the message body.",
    "Sign off with the company name, keep it under 130 words, and use plain text without markdown.",
    "",
    "DETAILS:",
    JSON.stringify({ invoice, client, company, daysOverdue }),
  ].join("\n");

  const reminderText = await runPrompt({
    contents: [{ role: "user", parts: [{ text: instructions }] }],
    config: { temperature: 0.6 },
  });

  const cleaned = reminderText.trim();
  const splitIndex = cleaned.indexOf("\n");
  let subject = "";
  let body = cleaned;

  if (splitIndex > -1) {
    subject = cleaned.slice(0, splitIndex).replace(/^subject:\s*/i, "").trim();
    body = cleaned.slice(splitIndex + 1).trim();
  }

  return { subject, body };
}

async function writeNote({ kind, prompt, items, client }) {
  ensureConfiguredClient();

  const goal =
    kind === "terms"
      ? "clear payment terms or closing notes for an invoice footer"
      : "a concise, professional line-item or service summary for an invoice";

  const instructions = [
    `Draft ${goal} in Indian English.`,
    "Use ₹ with Indian lakh/crore grouping for any amounts, and say GST instead of tax.",
    prompt ? `Additional guidance: ${prompt}` : "",
    "Keep it brief (1-3 sentences) in plain text with no markdown or intro text.",
    items?.length ? `Line items: ${JSON.stringify(items)}` : "",
    client ? `Client: ${JSON.stringify(client)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const noteText = await runPrompt({
    contents: [{ role: "user", parts: [{ text: instructions }] }],
    config: { temperature: 0.7 },
  });

  return noteText.trim();
}

module.exports = {
  parseReceipt,
  businessSummary,
  paymentReminder,
  writeNote,
};
