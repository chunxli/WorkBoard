import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import ConversationMarkdown from "./ConversationMarkdown";
import { ConversationPinsContext, ConversationPinsPanel } from "./ConversationPins";
import { normalizeConversationEvent } from "@/lib/session-conversation";

const eventId = `${"a".repeat(64)}:0`;
const pin = { id: "pin", sessionId: "session", eventId, line: 7, preview: "<child/>", timestamp: null, createdAt: "2026-11-03T00:00:00Z" };
const context = {
  pins: [pin], activePin: pin, loading: false, busy: false, error: null, notice: null,
  toggle: vi.fn(), navigate: vi.fn(), remove: vi.fn(), refresh: vi.fn(),
};
const event = (text: string) => normalizeConversationEvent({ type: "assistant.message", data: { content: text } }, "a".repeat(64), 0)!;

describe("precise conversation source-line Pins", () => {
  it("anchors paragraphs, headings, fenced code and indented code to their original source lines", () => {
    const text = "Introduction.\n\n# Section\n\n```xml\n<sample>\n<child/>\n</sample>\n```\n\n    first\n    second\n";
    const markup = renderToStaticMarkup(<ConversationPinsContext.Provider value={context}>
      <ConversationMarkdown event={event(text)} />
    </ConversationPinsContext.Provider>);
    const lines = [...markup.matchAll(/aria-label="(?:Pin|Unpin) output line (\d+)"/g)].map((match) => Number(match[1]));
    expect(lines).toEqual([1, 3, 6, 7, 8, 11, 12]);
    expect(markup).toContain(`data-conversation-event="${eventId}" data-conversation-line="7" data-pin-active="true"`);
    expect(markup).toContain('aria-label="Unpin output line 7" aria-pressed="true"');
    expect(markup.match(/aria-label="Copy code"/g)).toHaveLength(2);
    expect(markup).toContain('class="language-xml"');
  });

  it("keeps inline code unchanged, skips empty code lines and supports tilde fences and lists", () => {
    const text = "A paragraph with `inline`.\n\n~~~text\nfirst\n\nsecond\n~~~\n\n- list entry";
    const markup = renderToStaticMarkup(<ConversationPinsContext.Provider value={context}>
      <ConversationMarkdown event={event(text)} />
    </ConversationPinsContext.Provider>);
    expect(markup).toContain("<code>inline</code>");
    expect(markup).toContain('aria-label="Pin output line 4"');
    expect(markup).not.toContain('output line 5"');
    expect(markup).toContain('aria-label="Pin output line 6"');
    expect(markup).toContain('aria-label="Pin output line 9"');
  });

  it("does not enable Pins outside an available session context", () => {
    const markup = renderToStaticMarkup(<ConversationMarkdown event={event("```text\ncode\n```")} />);
    expect(markup).toContain('aria-label="Copy code"');
    expect(markup).not.toContain("output line");
  });

  it.each([
    ["    ```xml\n    literal\n    ```", [1, 2, 3]],
    ["> ```xml\n> <sample />\n> ```", [2]],
    ["- result:\n\n  ```xml\n  <sample />\n  ```", [1, 4]],
  ])("preserves exact source lines through indentation and nested Markdown: %j", (text, expected) => {
    const markup = renderToStaticMarkup(<ConversationPinsContext.Provider value={context}>
      <ConversationMarkdown event={event(String(text))} />
    </ConversationPinsContext.Provider>);
    const lines = [...markup.matchAll(/aria-label="(?:Pin|Unpin) output line (\d+)"/g)].map((match) => Number(match[1]));
    expect(lines).toEqual(expected);
  });

  it("places durable pin previews and distinct navigation/removal actions in the shelf", () => {
    const markup = renderToStaticMarkup(<ConversationPinsContext.Provider value={context}>
      <ConversationPinsPanel />
    </ConversationPinsContext.Provider>);
    expect(markup).toContain('aria-label="Conversation Pins"');
    expect(markup).toContain("Line 7");
    expect(markup).toContain('aria-label="Go to pinned line 7: &lt;child/&gt;"');
    expect(markup).toContain('aria-label="Remove Pin: &lt;child/&gt;"');
    expect(markup).not.toContain("<child/>");
  });

  it("keeps Pin errors explicit without replacing the saved list", () => {
    const markup = renderToStaticMarkup(<ConversationPinsContext.Provider value={{ ...context, error: "Source history changed." }}>
      <ConversationPinsPanel />
    </ConversationPinsContext.Provider>);
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("Source history changed.");
    expect(markup).toContain("Line 7");
  });

  it("rewrites local file://, session-state files, and relative links to new-tab Work file previews while blocking unsafe URLs", () => {
    const sessionId = "9b3ec276-fed7-463a-8024-2986f6af99f7";
    const text = [
      `[HTML 报告](file:///C:/Cases/demo/report.html#q7)`,
      `[IcM 草稿](file:///C:/private/session-state/${sessionId}/files/draft.html)`,
      `[相对文件](./notes/summary.html)`,
      `[外部文档](https://learn.microsoft.com/azure)`,
      `[恶意链接](javascript:alert(1))`,
    ].join("\n\n");
    const markup = renderToStaticMarkup(
      <ConversationMarkdown event={event(text)} workId="work-demo" sessionId={sessionId} lane="CASEIQ" />,
    );
    expect(markup).toContain(
      'href="/api/works/work-demo/files?target=C%3A%2FCases%2Fdemo%2Freport.html&amp;open=1#q7" target="_blank" rel="noopener noreferrer"',
    );
    expect(markup).toContain(
      `href="/api/works/work-demo/files?sessionId=${sessionId}&amp;sessionFile=draft.html&amp;open=1" target="_blank" rel="noopener noreferrer"`,
    );
    expect(markup).toContain(
      `href="/api/works/work-demo/files?path=notes%2Fsummary.html&amp;open=1&amp;lane=CASEIQ&amp;sessionId=${sessionId}" target="_blank" rel="noopener noreferrer"`,
    );
    expect(markup).toContain(
      'href="https://learn.microsoft.com/azure" target="_blank" rel="noopener noreferrer"',
    );
    expect(markup).not.toContain("javascript:");
    expect(markup).toContain("<span>恶意链接</span>");
  });

  it("omits external tracking images on render instead of issuing automatic network requests", () => {
    const markup = renderToStaticMarkup(
      <ConversationMarkdown
        event={event("![tracker](https://evil.example/pixel.png?leak=1)\n\n![chart](./chart.png)")}
        workId="work-demo"
      />,
    );
    expect(markup).not.toContain("https://evil.example/pixel.png");
    expect(markup).toContain("[External image omitted: tracker]");
    expect(markup).toContain('src="/api/works/work-demo/files?path=chart.png&amp;open=1"');
  });
});
