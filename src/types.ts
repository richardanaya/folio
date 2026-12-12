export type Atmosphere = 'nocturne' | 'sepia' | 'ivory';
export type PaperFinish = 'original' | 'warm' | 'midnight';
export type LayoutMode = 'single' | 'spread';

export interface OutlineNode {
  title: string;
  pageNumber: number | null;
  children: OutlineNode[];
}

export interface DocumentMeta {
  id: string;
  title: string;
  fileName: string;
  pageCount: number;
  outline: OutlineNode[];
}

export interface ReaderSettings {
  atmosphere: Atmosphere;
  paperFinish: PaperFinish;
  layout: LayoutMode;
  separateCover: boolean;
}
