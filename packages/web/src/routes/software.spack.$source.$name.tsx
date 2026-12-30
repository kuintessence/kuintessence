import { createFileRoute } from "@tanstack/react-router";
import { SoftwareSpackDetailPage } from "../components/software/SoftwareDetailPages";

function SoftwareSpackDetailRoute() {
  const { name, source } = Route.useParams();
  const { usecaseId } = Route.useSearch();
  return <SoftwareSpackDetailPage name={name} source={source} usecaseId={usecaseId} />;
}

export const Route = createFileRoute("/software/spack/$source/$name")({
  validateSearch: (search: Record<string, unknown>): { usecaseId?: string } =>
    typeof search.usecaseId === "string" && search.usecaseId ? { usecaseId: search.usecaseId } : {},
  component: SoftwareSpackDetailRoute,
});
