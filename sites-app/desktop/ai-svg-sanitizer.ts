const svgNamespace = "http://www.w3.org/2000/svg";
const tags = new Set([
  "svg", "g", "rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "text", "tspan",
  "defs", "marker", "linearGradient", "radialGradient", "stop", "title", "desc",
]);
const attributes = new Set([
  "id", "viewBox", "preserveAspectRatio", "x", "y", "x1", "y1", "x2", "y2", "dx", "dy",
  "width", "height", "rx", "ry", "cx", "cy", "r", "fx", "fy", "fr", "d", "points", "transform",
  "fill", "stroke", "color", "opacity", "fill-opacity", "fill-rule", "stroke-width", "stroke-opacity",
  "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset",
  "font-family", "font-size", "font-weight", "font-style", "letter-spacing", "text-anchor", "dominant-baseline",
  "alignment-baseline", "textLength", "lengthAdjust", "marker-start", "marker-mid", "marker-end",
  "markerWidth", "markerHeight", "markerUnits", "refX", "refY", "orient", "gradientUnits", "gradientTransform",
  "spreadMethod", "offset", "stop-color", "stop-opacity", "vector-effect",
]);
const paints = new Set(["fill", "stroke", "color", "stop-color", "marker-start", "marker-mid", "marker-end"]);
const textTags = new Set(["text", "tspan", "title", "desc"]);
const idPattern = /^[A-Za-z_][\w.-]{0,127}$/;

function safeAttribute(name: string, raw: string) {
  if (!attributes.has(name)) return false;
  const value = raw.trim();
  if (name === "id") return idPattern.test(value);
  if (paints.has(name)) {
    return /^url\(\s*#[A-Za-z_][\w.-]{0,127}\s*\)$/i.test(value)
      || /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([\d\s.,%+/-]+\))$/i.test(value);
  }
  return !/[\\<>]/.test(value) && !/\b(?:url|expression)\s*\(|(?:https?|data|javascript):/i.test(value);
}

function positiveDimension(value: string | null) {
  if (!value || !/^\d+(?:\.\d+)?(?:px)?$/i.test(value.trim())) return 0;
  const parsed = Number.parseFloat(value);
  return parsed > 0 && parsed <= 100_000 ? parsed : 0;
}

type Diagram = { state: "ready"; title: string; markup: string } | { state: "pending" } | { state: "code" };

export function sanitizeAiSvg(code: string): Diagram {
  const input = code.trim();
  if (!/^<svg(?=[\s/>]|$)/.test(input) || input.length > 48_000 || /<!DOCTYPE|<!ENTITY/i.test(input)
    || typeof DOMParser === "undefined") {
    return { state: "code" };
  }
  const parsed = new DOMParser().parseFromString(input, "image/svg+xml");
  const root = parsed.documentElement;
  if (parsed.getElementsByTagNameNS("*", "parsererror").length > 0) {
    const closed = /<\/svg\s*>\s*$/.test(input) || /^<svg[^<]*\/>\s*$/.test(input);
    return { state: closed ? "code" : "pending" };
  }
  if (root.localName !== "svg" || (root.namespaceURI !== null && root.namespaceURI !== svgNamespace)) {
    return { state: "code" };
  }
  const doc = parsed.implementation.createDocument(svgNamespace, "svg");
  const safeRoot = doc.documentElement;
  let remaining = 700;
  function copy(from: Element, into: Element, depth: number) {
    if (depth > 32 || remaining-- <= 0) return;
    for (const attr of Array.from(from.attributes)) {
      if (attr.namespaceURI === null && safeAttribute(attr.name, attr.value)) {
        into.setAttribute(attr.name, attr.value);
      }
    }
    for (const child of Array.from(from.childNodes)) {
      if (child.nodeType === 3 && textTags.has(from.localName)) {
        into.append(doc.createTextNode(child.textContent ?? ""));
      } else if (child.nodeType === 1 && remaining > 0 && depth < 32) {
        const element = child as Element;
        if (element.localName === "svg" || element.namespaceURI !== root.namespaceURI || !tags.has(element.localName)) continue;
        const safe = doc.createElementNS(svgNamespace, element.localName);
        copy(element, safe, depth + 1);
        into.append(safe);
      }
    }
  }
  copy(root, safeRoot, 0);
  const viewBox = (safeRoot.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  if (viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) {
    const width = positiveDimension(root.getAttribute("width"));
    const height = positiveDimension(root.getAttribute("height"));
    safeRoot.setAttribute("viewBox", width && height ? `0 0 ${width} ${height}` : "0 0 640 360");
  }
  safeRoot.removeAttribute("width");
  safeRoot.removeAttribute("height");
  const title = Array.from(safeRoot.children).find((item) => item.localName === "title")?.textContent?.trim().slice(0, 100)
    || "结构示意图";
  return { state: "ready", title, markup: new XMLSerializer().serializeToString(safeRoot) };
}
