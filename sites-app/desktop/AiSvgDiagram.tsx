import { useEffect, useMemo, useState } from "react";
import { Button } from "./DesktopControls";
import { sanitizeAiSvg } from "./ai-svg-sanitizer";
import { AsabaImageLightbox } from "./v2/AsabaImageLightbox";

export function AiSvgDiagram({ code, onPreview, language = "svg" }: {
  code: string;
  onPreview?: (src: string, alt: string) => void;
  language?: string;
}) {
  const diagram = useMemo(() => sanitizeAiSvg(code), [code]);
  const markup = diagram.state === "ready" ? diagram.markup : undefined;
  const document = useMemo(() => ({ markup }), [markup]);
  const [image, setImage] = useState<{ document: typeof document; src: string }>();
  const [enlarged, setEnlarged] = useState(false);
  const [showCode, setShowCode] = useState(false);
  useEffect(() => {
    const { markup } = document;
    if (!markup) return;
    const src = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml" }));
    setImage({ document, src });
    return () => URL.revokeObjectURL(src);
  }, [document]);

  const codeBlock = <pre><code className={`language-${language}`}>{code}</code></pre>;
  if (diagram.state === "code") return codeBlock;
  if (diagram.state === "pending") return <div className="asaba-svg-diagram" role="status">正在绘制示意图…</div>;
  const src = image?.document === document ? image.src : undefined;
  return <figure className="asaba-svg-diagram">
    <figcaption>
      <strong>{diagram.title}</strong>
      <div>
        <Button size="small" variant="ghost" disabled={!src} onClick={() => {
          if (!src) return;
          if (onPreview) onPreview(src, diagram.title);
          else setEnlarged(true);
        }}>放大查看</Button>
        <Button size="small" variant="ghost" aria-expanded={showCode} onClick={() => setShowCode(!showCode)}>
          {showCode ? "收起代码" : "查看代码"}
        </Button>
      </div>
    </figcaption>
    {src && <img src={src} alt={diagram.title} draggable={false} />}
    {showCode && codeBlock}
    <AsabaImageLightbox image={enlarged && src ? { src, alt: diagram.title } : null} onClose={() => setEnlarged(false)} />
  </figure>;
}
