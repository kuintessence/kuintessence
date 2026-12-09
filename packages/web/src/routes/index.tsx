import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { ProtectedRoute } from "../components/ProtectedRoute";

const Dashboard = lazy(() =>
  import("../components/dashboard/Dashboard").then((module) => ({ default: module.Dashboard })),
);

export const Route = createFileRoute("/")({
  component: () => (
    <ProtectedRoute>
      <Suspense fallback={null}>
        <Dashboard />
      </Suspense>
    </ProtectedRoute>
  ),
});
