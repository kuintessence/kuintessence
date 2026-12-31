import { createFileRoute } from "@tanstack/react-router";
import { SoftwareSpackDetailPage } from "../components/software/SoftwareDetailPages";

function SoftwareSpackDetailRoute() {
  const { name, source } = Route.useParams();
  const { usecaseId, packageId } = Route.useSearch();
  return (
    <SoftwareSpackDetailPage
      name={name}
      source={source}
      usecaseId={usecaseId}
      packageId={packageId}
    />
  );
}

export const Route = createFileRoute("/software/spack/$source/$name")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { usecaseId?: string; packageId?: string } => ({
    usecaseId:
      typeof search.usecaseId === "string" && search.usecaseId ? search.usecaseId : undefined,
    packageId:
      typeof search.packageId === "string" && search.packageId ? search.packageId : undefined,
  }),
  component: SoftwareSpackDetailRoute,
});
