import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import {
  buildContentBrief,
  checkCannibalization,
  clusterQuestions,
  dedupeQuestions,
  type ExistingPage,
} from "@/shared/revenue-boomers/question-miner";
import {
  estimateMiningCost,
  mineWithDataForSeo,
  mineWithSerper,
  type ProviderResult,
  type SerpQueue,
} from "./questionMinerProviders";

/**
 * Revenue Boomers agency-tools service: wires env-configured providers to
 * the pure shared logic. Every provider is optional; missing keys return
 * a not-configured status instead of throwing, and no key value is ever
 * returned to the client or logged.
 */

export interface AgencyProviderStatus {
  dataForSeo: boolean;
  serper: boolean;
  openPageRank: boolean;
  bingWebmaster: boolean;
  keywordsEverywhere: boolean;
  firecrawl: boolean;
}

async function providerConfig() {
  const [dataForSeoKey, serperApiKey] = await Promise.all([
    getOptionalEnvValue("DATAFORSEO_API_KEY"),
    getOptionalEnvValue("SERPER_API_KEY"),
  ]);
  // DATAFORSEO_API_KEY is the base64 of "login:password" (see
  // docs/DATAFORSEO_API_KEY.md); the Question Miner provider wants the pair.
  let dataForSeoLogin: string | undefined;
  let dataForSeoPassword: string | undefined;
  if (dataForSeoKey) {
    try {
      const decoded = atob(dataForSeoKey);
      const sep = decoded.indexOf(":");
      if (sep > 0) {
        dataForSeoLogin = decoded.slice(0, sep);
        dataForSeoPassword = decoded.slice(sep + 1);
      }
    } catch {
      // Malformed key: treat as not configured rather than failing the page.
    }
  }
  return { dataForSeoLogin, dataForSeoPassword, serperApiKey };
}

export async function getAgencyProviderStatus(): Promise<AgencyProviderStatus> {
  const [config, openPageRank, bing, keywordsEverywhere, firecrawl] =
    await Promise.all([
      providerConfig(),
      getOptionalEnvValue("OPEN_PAGERANK_API_KEY"),
      getOptionalEnvValue("BING_WMT_API_KEY"),
      getOptionalEnvValue("KEYWORDS_EVERYWHERE_API_KEY"),
      getOptionalEnvValue("FIRECRAWL_API_KEY"),
    ]);
  return {
    dataForSeo: Boolean(config.dataForSeoLogin && config.dataForSeoPassword),
    serper: Boolean(config.serperApiKey),
    openPageRank: Boolean(openPageRank),
    bingWebmaster: Boolean(bing),
    keywordsEverywhere: Boolean(keywordsEverywhere),
    firecrawl: Boolean(firecrawl),
  };
}

export interface MineQuestionsInput {
  seeds: string[];
  provider: "auto" | "dataforseo" | "serper";
  queue: SerpQueue;
  peopleAlsoAskClickDepth: number;
  existingPages: ExistingPage[];
}

export async function mineQuestions(input: MineQuestionsInput) {
  const config = await providerConfig();
  const options = {
    queue: input.queue,
    peopleAlsoAskClickDepth: input.peopleAlsoAskClickDepth,
  };
  const cost = estimateMiningCost({
    seedCount: input.seeds.length,
    queue: input.queue,
    peopleAlsoAskClickDepth: input.peopleAlsoAskClickDepth,
  });

  let result: ProviderResult;
  if (input.provider === "serper") {
    result = await mineWithSerper(config, input.seeds, options);
  } else {
    result = await mineWithDataForSeo(config, input.seeds, options);
    if (!result.configured && input.provider === "auto") {
      const fallback = await mineWithSerper(config, input.seeds, options);
      if (fallback.configured) result = fallback;
    }
  }

  if (!result.configured) {
    return {
      configured: false as const,
      provider: result.provider,
      reason: result.reason,
      estimatedCostUsd: cost.totalUsd,
      clusters: [],
    };
  }

  const questions = dedupeQuestions(result.questions);
  const clusters = clusterQuestions(questions).map((cluster) => {
    const cannibalization = checkCannibalization(cluster, input.existingPages);
    return {
      pillar: cluster.pillar,
      subQuestions: cluster.subQuestions,
      cannibalization,
      briefMarkdown: buildContentBrief(cluster, { cannibalization }),
    };
  });

  return {
    configured: true as const,
    provider: result.provider,
    estimatedCostUsd: result.estimatedCostUsd,
    questionCount: questions.length,
    clusters,
  };
}
