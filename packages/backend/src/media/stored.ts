// A media row as stored on an article (articles.media): a provider's or an extractor's image or
// video with whatever size is known. Read by analysis (editorial/input.ts) and by the public read
// layer (publication/items.ts).

export interface StoredMedia {
  kind: string;
  url: string;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
  poster?: string | null;
}
