import type { StoredArticle } from "../../app/types";
import { Button } from "../DesktopControls";
import { plainNoteExcerpt } from "./asabaNoteCatalog";
import { asabaCategoryLabels, asabaNoteCategory } from "./asabaNoteTaxonomy";

export function AsabaNoteSummaryGrid({ notes, projectTitles, onOpen, showCategory = true, loading = false }: {
  notes: StoredArticle[];
  projectTitles: ReadonlyMap<string, string>;
  onOpen: (id: string) => void;
  showCategory?: boolean;
  loading?: boolean;
}) {
  return <div className="asaba-note-grid" aria-busy={loading}>
    {notes.map((note) => {
      const project = projectTitles.get(note.projectId ?? "") || note.project;
      const additionalTags = note.tags.length - 2;
      return <Button key={note.id} className="asaba-note-card" variant="ghost" aria-label={note.title}
        onClick={() => onOpen(note.id)}>
        <strong>{note.title}</strong>
        <span className="asaba-note-excerpt">{plainNoteExcerpt(note.summary) || "暂无摘要"}</span>
        <span className="asaba-note-footer">
          <span className="asaba-note-footer-tags">
            {project && <span className="asaba-note-project" title={project}>{project}</span>}
            {showCategory && <span className="asaba-note-category">{asabaCategoryLabels[asabaNoteCategory(note)]}</span>}
            {note.tags.slice(0, 2).map((tag, index) => <span key={index} title={tag}>{tag}</span>)}
            {additionalTags > 0 && <span className="asaba-note-extra-tags">+{additionalTags}</span>}
          </span>
          <time dateTime={note.updated}>{note.updated.slice(0, 10)}</time>
        </span>
      </Button>;
    })}
  </div>;
}
