import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { FunctionMaps, type FunctionMapsProps } from "./function-maps/FunctionMaps";
import { useFluentAppearance } from "./ThemeProvider";
import { PageHeader } from "./ui/page";

function ListBreadcrumb({ title }: { title: string }) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t("workspace.navigation")}
      className="hidden md:flex items-center gap-2 text-sm"
    >
      <Link
        to="/"
        data-testid="list-parent"
        className="text-muted-foreground hover:text-brand hover:underline"
      >
        {t("nav.dashboard")}
      </Link>
      <ChevronRight size={15} className="text-muted-foreground" aria-hidden="true" />
      <span aria-current="page">{title}</span>
    </nav>
  );
}

interface ListPageHeaderProps extends ComponentProps<typeof PageHeader> {
  title: string;
  mapId?: string;
  onOpen?: FunctionMapsProps["onOpen"];
}

export function ListPageHeader({ title, mapId, onOpen, ...props }: ListPageHeaderProps) {
  const fluent = useFluentAppearance();
  const breadcrumb = fluent ? <ListBreadcrumb title={title} /> : undefined;
  const navigation = mapId ? (
    <FunctionMaps ids={[mapId]} onOpen={onOpen} common={breadcrumb} />
  ) : (
    breadcrumb
  );
  return (
    <>
      {fluent && navigation}
      <PageHeader title={title} {...props} />
      {!fluent && navigation}
    </>
  );
}
