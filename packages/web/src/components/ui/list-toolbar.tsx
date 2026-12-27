import type { ComponentProps, ReactNode } from "react";
import { SearchInput } from "./search-input";

export function ListToolbar({
  search,
  filters,
  children,
  actions,
}: {
  filters?: ReactNode;
  search: ComponentProps<typeof SearchInput> & { "data-testid"?: string };
  children?: ReactNode;
  actions?: ReactNode;
}) {
  if (filters) {
    return (
      <div className="kq-list-toolbar">
        {filters}
        <div className="kq-list-search">
          <SearchInput {...search} />
          {children}
          {actions}
        </div>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-wrap items-start gap-3">
      <div className="kq-fill-row flex-[4_1_32rem] fluent:sm:basis-80">
        <SearchInput containerClassName="basis-full sm:basis-64" {...search} />
        {children}
      </div>
      {actions ? (
        <div className="kq-fill-row flex-[1_1_auto] sm:flex-initial">{actions}</div>
      ) : null}
    </div>
  );
}
