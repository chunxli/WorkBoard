import ReactMarkdown, { type Components, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import CopyableCodeBlock from "@/components/CopyableCodeBlock";
import { transformConversationImageSrc, transformConversationLinkHref } from "@/lib/conversation-links";
import { rehypeDocumentationHeadings } from "@/lib/documentation-headings";

const defaultSafeUrlTransform: UrlTransform = (value, key) =>
  key === "src" ? transformConversationImageSrc(value) : transformConversationLinkHref(value);

const safeImageComponent: Components = {
  img: ({ src, alt }) =>
    src ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={src} alt={alt ?? ""} loading="lazy" referrerPolicy="no-referrer" />
    ) : (
      <span className="text-xs text-neutral-500" data-copy-exclude="true">
        {alt ? `[External image omitted: ${alt}]` : "[External image omitted]"}
      </span>
    ),
};

const copyableCodeComponents: Components = {
  pre: ({ children }) => <CopyableCodeBlock>{children}</CopyableCodeBlock>,
};

export default function MarkdownResult({
  content,
  compact = false,
  copyCodeBlocks = false,
  headingIds = false,
  components,
  urlTransform,
}: {
  content: string;
  compact?: boolean;
  copyCodeBlocks?: boolean;
  headingIds?: boolean;
  components?: Components;
  urlTransform?: UrlTransform;
}) {
  return (
    <div className={`markdown-result${compact ? " markdown-result-compact" : ""}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={headingIds ? [rehypeDocumentationHeadings] : []}
        urlTransform={urlTransform ?? defaultSafeUrlTransform}
        components={{ ...safeImageComponent, ...(copyCodeBlocks ? copyableCodeComponents : {}), ...components }}>{content}</ReactMarkdown>
    </div>
  );
}