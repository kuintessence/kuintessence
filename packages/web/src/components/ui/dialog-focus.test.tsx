import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, test } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { Sheet, SheetContent, SheetTitle } from "./sheet";

function ModalExample({
  sheet,
  removeOpener = false,
  customFocus = false,
}: {
  sheet?: boolean;
  removeOpener?: boolean;
  customFocus?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const Root = sheet ? Sheet : Dialog;
  const Content = sheet ? SheetContent : DialogContent;
  const Title = sheet ? SheetTitle : DialogTitle;
  return (
    <>
      <main id="main-content" tabIndex={-1}>
        {!(removeOpener && open) && (
          <button type="button" onClick={() => setOpen(true)}>
            Open
          </button>
        )}
        <button id="next-action" type="button">
          Next
        </button>
      </main>
      <Root open={open} onOpenChange={setOpen}>
        <Content
          aria-describedby={undefined}
          onCloseAutoFocus={
            customFocus
              ? (event) => {
                  event.preventDefault();
                  document.getElementById("next-action")?.focus();
                }
              : undefined
          }
        >
          <Title>Details</Title>
          <button type="button" onClick={() => setOpen(false)}>
            Done
          </button>
        </Content>
      </Root>
    </>
  );
}

describe("modal keyboard focus", () => {
  for (const sheet of [false, true]) {
    test(`restores the controlled ${sheet ? "sheet" : "dialog"} opener`, async () => {
      render(<ModalExample sheet={sheet} />);
      const opener = screen.getByText("Open");
      opener.focus();
      fireEvent.click(opener);
      const done = await screen.findByText("Done");
      await waitFor(() => expect(document.activeElement).toBe(done));
      fireEvent.click(done);
      await waitFor(() => expect(document.activeElement).toBe(opener));
    });
  }

  test("returns to main content if the opener was removed", async () => {
    render(<ModalExample removeOpener />);
    const opener = screen.getByText("Open");
    opener.focus();
    fireEvent.click(opener);
    const done = await screen.findByText("Done");
    await waitFor(() => expect(document.activeElement).toBe(done));
    fireEvent.click(done);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("main")));
  });

  test("honors the caller's post-action focus", async () => {
    render(<ModalExample customFocus />);
    const opener = screen.getByText("Open");
    opener.focus();
    fireEvent.click(opener);
    const done = await screen.findByText("Done");
    await waitFor(() => expect(document.activeElement).toBe(done));
    fireEvent.click(done);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Next")));
  });
});
