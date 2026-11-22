import { BrandLogo, brandForLink } from "../BrandLogo";
import type { QuickLink } from "../../app/workspace-preferences";

export function AsabaQuickLinkIcon({ link }: { link: QuickLink }) {
  const brand = brandForLink(link.url, link.title);
  const letter = Array.from(link.title.trim())[0]?.toUpperCase() || "?";
  const tone = (letter.codePointAt(0) ?? 0) % 4;
  return (
    <span className="asaba-v2-link-icon" data-tone={tone} aria-hidden="true">
      {brand ? <BrandLogo brand={brand} /> : letter}
    </span>
  );
}
