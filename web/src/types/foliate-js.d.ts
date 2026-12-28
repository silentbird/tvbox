declare module 'foliate-js/view.js' {
  export interface FoliateTOCItem {
    label: string;
    href?: string;
    subitems?: FoliateTOCItem[];
  }
  export interface FoliateSection {
    id: string;
    cfi?: string;
    size?: number;
    linear?: string;
    createDocument?: () => Promise<Document>;
    load?: () => Promise<string>;
    unload?: () => void;
    resolveHref?: (href: string) => string;
  }
  export interface FoliateBook {
    metadata?: {
      title?: string | Record<string, string>;
      author?: string | { name?: string | Record<string, string> } | Array<string | { name?: string | Record<string, string> }>;
      language?: string | string[];
      description?: string;
    };
    dir?: string;
    rendition?: { layout?: string };
    toc?: FoliateTOCItem[];
    sections: FoliateSection[];
    getCover?: () => Promise<Blob | null>;
    resolveHref?: (href: string) => { index: number; anchor?: (doc: Document) => Element | Range } | Promise<{ index: number; anchor?: (doc: Document) => Element | Range }>;
    destroy?: () => void;
    transformTarget?: EventTarget;
  }
  export interface FoliateLocation {
    fraction?: number;
    section?: { current: number; total: number };
    location?: { current: number; next: number; total: number };
    tocItem?: { label: string; href?: string };
    pageItem?: { label: string };
    cfi?: string;
    range?: Range;
    index?: number;
  }
  export interface FoliateSearchExcerpt {
    pre: string;
    match: string;
    post: string;
  }
  export interface FoliateSearchSubitem {
    cfi: string;
    excerpt: FoliateSearchExcerpt;
  }
  export interface FoliateSearchResult {
    progress?: number;
    label?: string;
    subitems?: FoliateSearchSubitem[];
    cfi?: string;
    excerpt?: FoliateSearchExcerpt;
  }
  export interface FoliateRenderer extends HTMLElement {
    setStyles?: (css: string) => void;
    getContents: () => Array<{ doc: Document; index: number; overlayer?: unknown }>;
    page?: number;
    pages?: number;
    scrolled?: boolean;
    goTo: (target: unknown) => Promise<void>;
    prev: (distance?: number) => Promise<void>;
    next: (distance?: number) => Promise<void>;
    destroy?: () => void;
  }
  export interface FoliateViewElement extends HTMLElement {
    book: FoliateBook;
    renderer: FoliateRenderer;
    isFixedLayout: boolean;
    lastLocation?: FoliateLocation;
    history: EventTarget & {
      back: () => void;
      forward: () => void;
      canGoBack: boolean;
      canGoForward: boolean;
      clear: () => void;
    };
    open: (file: File | Blob | string | FoliateBook) => Promise<void>;
    close: () => void;
    init: (opts: { lastLocation?: string | number | null; showTextStart?: boolean }) => Promise<void>;
    goTo: (target: string | number | { fraction: number }) => Promise<unknown>;
    goToFraction: (frac: number) => Promise<void>;
    prev: (distance?: number) => Promise<void>;
    next: (distance?: number) => Promise<void>;
    goLeft: () => Promise<void>;
    goRight: () => Promise<void>;
    search: (opts: { query: string; index?: number; matchCase?: boolean; wholeWords?: boolean }) => AsyncGenerator<FoliateSearchResult | 'done', void, unknown>;
    clearSearch: () => void;
  }
  export function makeBook(file: File | Blob | string): Promise<FoliateBook>;
}

declare module 'foliate-js/footnotes.js' {
  import type { FoliateBook, FoliateViewElement } from 'foliate-js/view.js';
  export class FootnoteHandler extends EventTarget {
    detectFootnotes: boolean;
    handle(book: FoliateBook, event: CustomEvent<{ a: HTMLAnchorElement; href: string; follow?: boolean }>): Promise<void> | undefined;
  }
  export type FootnoteRenderDetail = {
    view: FoliateViewElement;
    href: string;
    type: string | null;
    hidden: boolean;
    target: Element | null;
  };
}

declare module 'opencc-js/cn2t' {
  export function Converter(opts: { from: string; to: string }): (text: string) => string;
}

declare module 'opencc-js/t2cn' {
  export function Converter(opts: { from: string; to: string }): (text: string) => string;
}
