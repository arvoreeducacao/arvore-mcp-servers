export interface StoredFile {
  content: string;
  tag: string;
}

export interface ListedFile {
  slug: string;
  tag: string;
  size: number;
}

export interface TeamStore {
  author(): Promise<string>;
  list(): Promise<ListedFile[]>;
  read(slug: string): Promise<StoredFile | null>;
  write(slug: string, content: string, expected: string | null): Promise<void>;
  remove(slug: string): Promise<void>;
  previous(slug: string): Promise<string | null>;
}

export class ChangedError extends Error {
  constructor() {
    super("the memory changed since it was read");
    this.name = "ChangedError";
  }
}
