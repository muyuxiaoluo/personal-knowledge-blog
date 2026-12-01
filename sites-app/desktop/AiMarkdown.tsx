import { isValidElement } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { AiSvgDiagram } from "./AiSvgDiagram";

const diagramLanguage = /(?:^|\s)language-(svg|asaba-svg)(?:\s|$)/;
const components: Components = {
  code: ({ children, className, node: _node, ...props }) => {
    const language = className?.match(diagramLanguage)?.[1];
    return language && typeof children === "string"
      ? <AiSvgDiagram code={children} language={language} />
      : <code {...props} className={className}>{children}</code>;
  },
  pre: ({ children, node, ...props }) => {
    const code = node?.children[0];
    const classNames = code?.type === "element" && code.tagName === "code" ? code.properties.className : undefined;
    if (Array.isArray(classNames) && diagramLanguage.test(classNames.join(" ")) && isValidElement(children)) {
      return children;
    }
    return <pre {...props}>{children}</pre>;
  },
};

export function AiMarkdown({ children, asaba = false }: { children: string; asaba?: boolean }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[[rehypeKatex, { trust: false, strict: "ignore" }]]}
    components={asaba ? { ...components, img: ({ alt }) => alt ? <span>{alt}</span> : null } : components}>{children}</ReactMarkdown>;
}
