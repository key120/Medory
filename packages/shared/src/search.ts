import { z } from "zod";

export type SearchResults = {
  members: Array<{ id: string; name: string }>;
  conversations: Array<{ id: string; member_id: string; member_name: string; title: string }>;
  documents: Array<{ id: string; member_id: string; member_name: string; file_name: string }>;
};

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
});
export type SearchQuery = z.infer<typeof searchQuerySchema>;
