interface SearchableRecording {
  name: string;
  notes?: string;
  comments?: { text: string }[];
  uploads?: SearchableRecording[];
}

// Search only recordings delivered to this viewer, including alternate takes.
export function matchesRecording(recording: SearchableRecording, normalizedQuery: string): boolean {
  return !normalizedQuery
    || recording.name.toLowerCase().includes(normalizedQuery)
    || !!recording.notes?.toLowerCase().includes(normalizedQuery)
    || !!recording.comments?.some(comment => comment.text.toLowerCase().includes(normalizedQuery))
    || !!recording.uploads?.some(take => matchesRecording(take, normalizedQuery));
}
