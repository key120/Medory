import { z } from "zod";

export const citationSchema = z.object({
  doc_id: z.string().min(1),
  chunk_id: z.string().min(1),
  doc_name: z.string().min(1),
  doc_date: z.string().nullable(),
  quote: z.string().min(1),
  char_start: z.number().int().nonnegative().nullable(),
  char_end: z.number().int().nonnegative().nullable(),
});

export const tokenUsageSchema = z.object({
  prompt: z.number().int().nonnegative(),
  completion: z.number().int().nonnegative(),
});

export const messageSchema = z.object({
  id: z.string().min(1),
  conversation_id: z.string().min(1),
  member_id: z.string().min(1),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  citations: z.array(citationSchema),
  model: z.string().nullable().optional(),
  token_usage: tokenUsageSchema.nullable().optional(),
  created_at: z.number(),
});

export type Citation = z.infer<typeof citationSchema>;
export type TokenUsage = z.infer<typeof tokenUsageSchema>;
export type Message = z.infer<typeof messageSchema>;

export type ConversationSummary = {
  id: string;
  member_id: string;
  title: string;
  created_at: number;
  updated_at: number;
  message_count: number;
};

export type ConversationDetail = ConversationSummary & {
  messages: Message[];
};

export const createConversationSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
});
export type CreateConversationRequest = z.infer<typeof createConversationSchema>;

export const renameConversationSchema = z.object({
  title: z.string().trim().min(1).max(200),
});
export type RenameConversationRequest = z.infer<typeof renameConversationSchema>;

export const sendMessageSchema = z.object({
  content: z.string().trim().min(1).max(20_000),
});
export type SendMessageRequest = z.infer<typeof sendMessageSchema>;

export const chatStreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message-start"), message_id: z.string() }),
  z.object({ type: z.literal("token"), delta: z.string() }),
  z.object({ type: z.literal("citation"), citation: citationSchema }),
  z.object({ type: z.literal("message-complete"), message: messageSchema }),
  z.object({ type: z.literal("error"), code: z.string() }),
]);
export type ChatStreamEvent = z.infer<typeof chatStreamEventSchema>;
