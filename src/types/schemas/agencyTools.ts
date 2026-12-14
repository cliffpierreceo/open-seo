import { z } from "zod";

// Revenue Boomers agency tools (Question Miner etc.). Seeds are capped so a
// single run stays a deliberate, budgetable action.
export const agencyToolsProjectSchema = z.object({
  projectId: z.string().min(1),
});

export const mineQuestionsSchema = z.object({
  projectId: z.string().min(1),
  seeds: z.array(z.string().trim().min(1).max(200)).min(1).max(25),
  provider: z.enum(["auto", "dataforseo", "serper"]).default("auto"),
  queue: z.enum(["standard", "live"]).default("live"),
  peopleAlsoAskClickDepth: z.number().int().min(0).max(4).default(2),
  existingPages: z
    .array(
      z.object({
        url: z.string().max(2048),
        title: z.string().max(500).optional(),
        h1: z.string().max(500).optional(),
      }),
    )
    .max(500)
    .default([]),
});
