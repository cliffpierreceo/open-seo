import { createFileRoute } from "@tanstack/react-router";
import { AgencyToolsPage } from "@/client/features/agency-tools/AgencyToolsPage";
import { pageHead } from "@/client/lib/pageHead";

export const Route = createFileRoute("/_app/p/$projectId/agency-tools")({
  head: () => pageHead("Agency Tools"),
  component: AgencyToolsRoute,
});

function AgencyToolsRoute() {
  const { projectId } = Route.useParams();
  return <AgencyToolsPage key={projectId} projectId={projectId} />;
}
