import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { observeVisibleMentionsFork } from "./mentionVisibility.fork";

it("reads only visible mentioned messages and observes newly mounted rows", async () => {
  const read = vi.fn();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  using _focus = { [Symbol.dispose]: () => focused.mockRestore() };
  // This observer needs DOM layout, not a router.
  await using screen = await render(
    <div data-testid="viewport">
      <div data-message-id="first">First message</div>
      <div data-testid="space" />
      <div data-message-id="second">Second message</div>
    </div>,
    { router: false },
  );
  const viewport = screen.getByTestId("viewport").element() as HTMLDivElement;
  viewport.style.height = "100px";
  viewport.style.overflow = "auto";
  screen.getByTestId("space").element().style.height = "300px";
  const stop = observeVisibleMentionsFork({
    viewport,
    messageIds: ["first", "second", "third"],
    onRead: read,
  });
  using _observer = { [Symbol.dispose]: stop };
  await vi.waitFor(() => expect(read.mock.calls).toEqual([["first"]]));
  viewport.scrollTop = viewport.scrollHeight;
  await vi.waitFor(() => expect(read.mock.calls).toEqual([["first"], ["second"]]));
  const third = document.createElement("div");
  third.dataset.messageId = "third";
  third.textContent = "Third message";
  third.style.height = "2000px";
  viewport.append(third);
  viewport.scrollTop = third.offsetTop - viewport.offsetTop - viewport.clientHeight + 4;
  await vi.waitFor(() => expect(read.mock.calls).toEqual([["first"], ["second"], ["third"]]));
});

it("reads nothing while the window is unfocused, then reads rows in view on focus", async () => {
  const read = vi.fn();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  using _focus = { [Symbol.dispose]: () => focused.mockRestore() };
  await using screen = await render(
    <div data-testid="viewport">
      <div data-message-id="first">First message</div>
    </div>,
    { router: false },
  );
  const viewport = screen.getByTestId("viewport").element() as HTMLDivElement;
  const stop = observeVisibleMentionsFork({ viewport, messageIds: ["first"], onRead: read });
  using _observer = { [Symbol.dispose]: stop };
  // A later observer's first delivery follows the one under test in the same update.
  const delivered = vi.fn();
  const probe = new IntersectionObserver(delivered, { root: viewport });
  probe.observe(viewport.firstElementChild!);
  using _probe = { [Symbol.dispose]: () => probe.disconnect() };
  await vi.waitFor(() => expect(delivered).toHaveBeenCalled());
  expect(read).not.toHaveBeenCalled();
  focused.mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(read.mock.calls).toEqual([["first"]]));
});
