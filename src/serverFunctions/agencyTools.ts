import { createServerFn } from "@tanstack/react-start";
import {
  getAgencyProviderStatus,
  mineQuestions,
} from "@/server/features/revenue-boomers/agencyToolsService";
import { requireProjectContext } from "@/serverFunctions/middleware";
import {
  agencyToolsProjectSchema,
  mineQuestionsSchema,
} from "@/types/schemas/agencyTools";

export const getAgencyToolsStatus = createServerFn({ method: "GET" })
  .middleware(requireProjectContext)
  .validator(agencyToolsProjectSchema)
  .handler(async () => getAgencyProviderStatus());

export const mineAgencyQuestions = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(mineQuestionsSchema)
  .handler(async ({ data }) =>
    mineQuestions({
      seeds: data.seeds,
      provider: data.provider,
      queue: data.queue,
      peopleAlsoAskClickDepth: data.peopleAlsoAskClickDepth,
      existingPages: data.existingPages,
    }),
  );
