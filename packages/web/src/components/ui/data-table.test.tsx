import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { nativeControl } from "../../lib/test-resource-field";
import type { DataTableColumn } from "./data-table";
import { DataTable } from "./data-table";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
afterEach(cleanup);

const data = Array.from({ length: 32 }, (_, id) => ({
  id,
  name: `Job ${String(id).padStart(2, "0")}`,
}));
const columns: DataTableColumn<(typeof data)[number]>[] = [{ accessorKey: "name", header: "Name" }];

test("filtering retains pagination when the selected page size is smaller than the default", async () => {
  const rows = data.map((row) => ({
    ...row,
    name: `${row.id < 20 ? "CPU" : "GPU"} ${row.name}`,
  }));
  const view = render(<DataTable columns={columns} data={rows} pageSize={25} />);
  fireEvent.change(
    nativeControl(screen.getByRole("combobox", { name: "common.pagination.rowsPerPage" })),
    {
      target: { value: "10" },
    },
  );
  view.rerender(<DataTable columns={columns} data={rows} pageSize={25} globalFilter="CPU" />);
  await waitFor(() => expect(screen.getAllByRole("cell")[0]?.textContent).toBe("CPU Job 00"));
  fireEvent.click(screen.getByRole("button", { name: "common.pagination.next" }));
  await waitFor(() => expect(screen.getAllByRole("cell")[0]?.textContent).toBe("CPU Job 10"));
  expect(screen.getAllByRole("cell")).toHaveLength(10);
});

test("sort and pagination controls do not submit their enclosing form", async () => {
  const submit = vi.fn((event: React.FormEvent) => event.preventDefault());
  render(
    <form onSubmit={submit}>
      <DataTable columns={columns} data={data} pageSize={10} />
    </form>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Name" }));
  expect(screen.getByRole("columnheader").getAttribute("aria-sort")).toBe("ascending");
  fireEvent.click(screen.getByRole("button", { name: "Name" }));
  expect(screen.getByRole("columnheader").getAttribute("aria-sort")).toBe("descending");
  expect(screen.getAllByRole("cell")[0]?.textContent).toBe("Job 31");
  fireEvent.click(screen.getByRole("button", { name: "common.pagination.next" }));
  await waitFor(() => expect(screen.getAllByRole("cell")[0]?.textContent).toBe("Job 21"));
  expect(submit).not.toHaveBeenCalled();
});

test("page size stays adjustable on one page and filtering resets an out-of-range page", async () => {
  const view = render(<DataTable columns={columns} data={data} pageSize={10} />);
  await waitFor(() => expect(screen.getAllByRole("cell")[0]?.textContent).toBe("Job 00"));
  const size = screen.getByRole("combobox", { name: "common.pagination.rowsPerPage" });
  fireEvent.change(nativeControl(size), { target: { value: "50" } });
  expect(screen.getAllByRole("cell")).toHaveLength(32);
  fireEvent.change(nativeControl(size), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: "common.pagination.next" }));
  await waitFor(() => expect(screen.getAllByRole("cell")[0]?.textContent).toBe("Job 10"));
  view.rerender(<DataTable columns={columns} data={data} pageSize={10} globalFilter="Job 00" />);
  await waitFor(() => expect(screen.getByRole("cell").textContent).toBe("Job 00"));
  view.rerender(<DataTable columns={columns} data={data} pageSize={10} globalFilter="missing" />);
  await waitFor(() => expect(screen.getByRole("cell").textContent).toBe("common.empty"));
  expect(screen.queryByRole("combobox")).toBeNull();
});

test("server mode delegates filtering, sorting and paging without changing the supplied page", () => {
  const sort = vi.fn();
  const paginate = vi.fn();
  render(
    <DataTable
      columns={columns}
      data={[
        { id: 8, name: "Job 08" },
        { id: 2, name: "Job 02" },
      ]}
      manualFiltering
      manualPagination
      manualSorting
      globalFilter="never-match"
      rowCount={81}
      pagination={{ pageIndex: 2, pageSize: 10 }}
      sorting={[]}
      onSortingChange={sort}
      onPaginationChange={paginate}
    />,
  );
  expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["Job 08", "Job 02"]);
  fireEvent.click(screen.getByRole("button", { name: "Name" }));
  expect(sort).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole("cell")[0]?.textContent).toBe("Job 08");
  fireEvent.click(screen.getByRole("button", { name: "common.pagination.next" }));
  expect(paginate).toHaveBeenCalledTimes(1);
});

test("card layouts preserve the loading and filtered empty states and clear stale cards", () => {
  const renderRow = (row: (typeof data)[number]) => <span>{row.name}</span>;
  const common = { columns, renderRow, manualFiltering: true };
  const view = render(<DataTable {...common} data={[]} emptyState="Loading members" />);
  expect(screen.getByRole("status").textContent).toBe("Loading members");
  view.rerender(<DataTable {...common} data={data.slice(0, 1)} />);
  expect(screen.getByText("Job 00")).toBeTruthy();
  expect(screen.queryByText("Loading members")).toBeNull();
  view.rerender(<DataTable {...common} data={[]} emptyState="No matching members" />);
  expect(screen.queryByText("Job 00")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("No matching members");
});
